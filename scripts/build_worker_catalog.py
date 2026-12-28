"""Build worker/generated/census-catalog.json from public/censo/.

The catalog gives the Worker/DO the species list and canonical enums without
bundling the full census snapshot.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CENSO_DIR = ROOT / "public" / "censo"
DEFAULT_OUT = ROOT / "worker" / "generated" / "census-catalog.json"

FORMS = ["Tree", "Palm", "Shrub", "Grass"]
OBSERVATION_SOURCES = ["campo", "foto", "vecino", "otro"]
SPECIES_FIELDS = ("name", "slug", "common", "family", "form", "origin")


def _unique(values: list[Any]) -> list[str]:
    seen: list[str] = []
    for value in values:
        if isinstance(value, str) and value and value not in seen:
            seen.append(value)
    return seen


def canonical_enums(censo_dir: Path | str = DEFAULT_CENSO_DIR) -> dict[str, list[str]]:
    trees = json.loads((Path(censo_dir) / "trees.json").read_text(encoding="utf-8"))
    values = trees["dict"]
    return {
        "estado": _unique([value for value in values["estado"] if value]),
        "riesgo": _unique([value for value in values["riesgo"] if value and value != "sin_dato"]),
        "empl": _unique([value for value in values["empl"] if value]),
        "barrio": _unique([value for value in values["barrio"] if value]),
        "form": list(FORMS),
        "observation_source": list(OBSERVATION_SOURCES),
    }


def build_catalog(censo_dir: Path | str = DEFAULT_CENSO_DIR) -> dict[str, Any]:
    censo_dir = Path(censo_dir)
    species_doc = json.loads((censo_dir / "species.json").read_text(encoding="utf-8"))
    species = []
    for entry in species_doc.get("species", []):
        item = {field: entry.get(field) for field in SPECIES_FIELDS}
        if not all(isinstance(item[field], str) and item[field] for field in ("name", "slug", "common", "family", "form", "origin")):
            raise ValueError(f"Entrada de especie incompleta en species.json: {entry.get('name')!r}")
        species.append(item)
    species.sort(key=lambda item: item["name"])
    names = [item["name"] for item in species]
    if len(names) != len(set(names)):
        raise ValueError("Nombres de especie duplicados en species.json")
    return {"species": species, "enums": canonical_enums(censo_dir)}


def render(censo_dir: Path | str = DEFAULT_CENSO_DIR) -> bytes:
    payload = build_catalog(censo_dir)
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return (text + "\n").encode("utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args(argv)
    out = Path(args.out)
    content = render()
    if args.check:
        if out.exists() and out.read_bytes() == content:
            print(f"OK: {out} matches public/censo/")
            return 0
        print(f"DRIFT: {out} does not match public/censo/ (run pnpm run data:api)")
        return 1
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(content)
    print(f"Wrote {out} ({len(content)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
