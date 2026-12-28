"""Download the public Barranquilla Verde urban-tree census (Fases 1 and 2).

The observatory API only exposes per-tree detail endpoints (no bulk download), so this
script fetches the layer index, the point arrays and every tree detail with a small
thread pool, caching completed chunks on disk so the run can be resumed safely.

Run with:
  uv run --with requests --no-project python scripts/fetch_bv_arbolado.py
"""

from __future__ import annotations

import argparse
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests

API = "https://observatorio.barranquillaverde.gov.co/api"
HEADERS = {"User-Agent": "Mozilla/5.0", "X-Requested-With": "bv-dashboard"}
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "data" / "raw" / "barranquilla_verde"

_print_lock = threading.Lock()


def log(*parts) -> None:
    with _print_lock:
        print(*parts, flush=True)


def new_session() -> requests.Session:
    session = requests.Session()
    session.headers.update(HEADERS)
    return session


def get_json(session: requests.Session, url: str, params=None, attempts: int = 4):
    delay = 0.6
    last_err = None
    for attempt in range(1, attempts + 1):
        try:
            res = session.get(url, params=params, timeout=30)
            if res.status_code == 200:
                return res.json()
            last_err = RuntimeError(f"HTTP {res.status_code}: {res.text[:160]}")
            if res.status_code in (400, 401, 403, 404, 422):
                break
        except Exception as err:  # network hiccups
            last_err = err
        if attempt < attempts:
            time.sleep(delay * attempt)
    raise RuntimeError(f"No se pudo obtener {url}: {last_err}")


def fetch_capas(session: requests.Session, out: Path):
    capas = get_json(session, f"{API}/arbolado/capas")
    (out / "capas.json").write_text(json.dumps(capas, ensure_ascii=False, indent=2), encoding="utf-8")
    return capas


def fetch_puntos(session: requests.Session, out: Path, fase: int, version: str):
    path = out / f"fase{fase}_puntos_v{version}.json"
    if path.exists():
        try:
            cached = json.loads(path.read_text(encoding="utf-8"))
            if cached.get("v") == version and len(cached.get("lat", [])) == cached.get("total"):
                return cached
        except Exception:
            pass
    data = get_json(session, f"{API}/arbolado/capas/{fase}/puntos", params={"v": version})
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return data


def valid_chunk(path: Path, start: int, end: int) -> bool:
    if not path.exists():
        return False
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return False
    if not isinstance(rows, list) or len(rows) != end - start:
        return False
    return all(isinstance(r, dict) and r.get("n") == start + i for i, r in enumerate(rows))


def fetch_chunk(version: str, fase: int, start: int, end: int, folder: Path) -> int:
    session = new_session()
    rows = []
    for n in range(start, end):
        detail = get_json(session, f"{API}/arbolado/cargas/{version}/arboles/{n}")
        rows.append({"n": n, **detail})
    target = folder / f"{start:05d}-{end - 1:05d}.json"
    tmp = target.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(target)
    return len(rows)


def fetch_fase(session: requests.Session, out: Path, capa: dict, chunk_size: int, workers: int, max_chunks: int | None):
    fase = int(capa["fase"])
    version = capa["version"]
    total = int(capa["total"])
    folder = out / f"fase{fase}_detalles_v{version}"
    folder.mkdir(parents=True, exist_ok=True)

    puntos = fetch_puntos(session, out, fase, version)
    if len(puntos.get("lat", [])) != total or len(puntos.get("lon", [])) != total:
        raise RuntimeError(f"Fase {fase}: puntos inconsistentes ({len(puntos.get('lat', []))} vs total {total})")

    tasks = []
    for start in range(0, total, chunk_size):
        end = min(start + chunk_size, total)
        target = folder / f"{start:05d}-{end - 1:05d}.json"
        if not valid_chunk(target, start, end):
            tasks.append((start, end))
    if max_chunks is not None:
        tasks = tasks[:max_chunks]

    pending = sum(end - start for start, end in tasks)
    log(f"[fase {fase}] total={total} version={version} chunks_pendientes={len(tasks)} registros_pendientes={pending}")
    if not tasks:
        return

    started = time.time()
    done = 0
    failures = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(fetch_chunk, version, fase, start, end, folder): (start, end) for start, end in tasks}
        for future in as_completed(futures):
            start, end = futures[future]
            try:
                future.result()
                done += (end - start)
            except Exception as err:
                failures.append((start, end, str(err)))
                log(f"[fase {fase}] ERROR chunk {start}-{end - 1}: {err}")
                continue
            elapsed = max(time.time() - started, 1e-6)
            rate = done / elapsed
            remaining = pending - done
            eta_min = (remaining / rate) / 60 if rate else 0
            log(
                f"[fase {fase}] {done}/{pending} ({done / max(pending, 1) * 100:.1f}%) "
                f"{rate:.1f} req/s ETA {eta_min:.1f} min"
            )
    if failures:
        log(f"[fase {fase}] terminó con {len(failures)} chunks fallidos; vuelve a ejecutar para reintentar")


def combine(out: Path, capas: list[dict]) -> None:
    total_rows = 0
    for capa in capas:
        fase = int(capa["fase"])
        version = capa["version"]
        total = int(capa["total"])
        folder = out / f"fase{fase}_detalles_v{version}"
        rows = []
        chunks = sorted(folder.glob("*.json"))
        for path in chunks:
            rows.extend(json.loads(path.read_text(encoding="utf-8")))
        rows.sort(key=lambda r: r["n"])
        if len(rows) != total or [r["n"] for r in rows] != list(range(total)):
            log(f"[fase {fase}] combinado incompleto: {len(rows)}/{total}; no se escribe consolidado")
            continue
        target = out / f"fase{fase}_arboles_v{version}.json"
        target.write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        total_rows += len(rows)
        log(f"[fase {fase}] consolidado {target.name} ({len(rows)} árboles, {target.stat().st_size / 1e6:.1f} MB)")
    log(f"total consolidado: {total_rows} árboles")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--chunk-size", type=int, default=100)
    parser.add_argument("--fases", default="all", help="all o lista separada por comas, p. ej. 1,2")
    parser.add_argument("--max-chunks", type=int, default=None, help="límite de chunks por fase (pruebas)")
    parser.add_argument("--no-combine", action="store_true")
    args = parser.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    session = new_session()
    capas = fetch_capas(session, args.out)
    if args.fases != "all":
        wanted = {int(x) for x in args.fases.split(",") if x.strip()}
        capas = [c for c in capas if int(c["fase"]) in wanted]

    for capa in capas:
        fetch_fase(session, args.out, capa, args.chunk_size, args.workers, args.max_chunks)

    if not args.no_combine and args.max_chunks is None:
        combine(args.out, capas)


if __name__ == "__main__":
    main()
