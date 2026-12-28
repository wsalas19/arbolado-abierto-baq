"""ETL del censo total de Arbolado Abierto BAQ.

Unifica el censo 2023 de Barrio Abajo y el censo 2026 de Barranquilla Verde en un solo
registro y catálogo de especies.

Regla de integración:
  - Barrio Abajo se georreferencia EXCLUSIVAMENTE con los 1.256 registros de Barrio Abajo
    2023. Los 893 registros de Barranquilla Verde que caen dentro del polígono NO se añaden
    como árboles nuevos.
  - Esos 893 registros se usan solo para intentar enriquecer con metadatos de Barranquilla
    Verde (estado, riesgo, emplazamiento, código, concepto técnico) a los árboles 2023 que
    sean la misma especie, vecinos más cercanos mutuos, uno a uno, a <= 10 m y con margen
    claro frente al segundo candidato.
  - Los 37.263 registros de Barranquilla Verde fuera del polígono se incorporan completos.

Salidas:
  public/censo/trees.json      registro compacto columnar
  public/censo/species.json    catálogo único de especies identificadas
  public/censo/stats.json      resumen del censo total
  public/censo/meta.json       procedencia y conteos
  public/context/mask_fuera_cobertura.geojson
  data/processed/censo/arbolado_abierto.jsonl  registro normalizado completo
  data/processed/censo/bv_inside_matches.json  QA del cruce BV interior -> 2023

Run: uv run --with shapely --no-project python scripts/prepare_arbolado_abierto.py
"""

from __future__ import annotations

import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
sys.path.insert(0, str(SCRIPTS))
import prepare_bv_trees as bv  # noqa: E402

LEGACY = ROOT / "data" / "processed" / "barrio_abajo_2023"
RAW_BV = ROOT / "data" / "raw" / "barranquilla_verde"
OUT = ROOT / "public" / "censo"
OUT.mkdir(parents=True, exist_ok=True)
MASK_OUT = ROOT / "public" / "context" / "mask_fuera_cobertura.geojson"
PROCESSED = ROOT / "data" / "processed" / "censo"
PROCESSED.mkdir(parents=True, exist_ok=True)

BAD_COMMONS = {"Plantas", "dicots"}

# Correcciones de familias mal escritas en la fuente Barranquilla Verde.
FAMILY_FIXES = {
    "Anacardiacaeae": "Anacardiaceae",
    "Combrataceae": "Combretaceae",
    "Rutacea": "Rutaceae",
    "Lytraceae": "Lythraceae",
    "Malvacear": "Malvaceae",
    "Chrysbalanaceae": "Chrysobalanaceae",
    "Colophyllaceae": "Calophyllaceae",
    "Asteracea": "Asteraceae",
    "Erytrhroxilaceae": "Erythroxylaceae",
    "Malphigiaceae": "Malpighiaceae",
    "Streliziaceae": "Strelitziaceae",
}

# Una sola familia canónica por especie (resuelve etiquetas contradictorias de la fuente).
FAMILY_BY_SPECIES = {
    "Alstonia scholaris": "Apocynaceae",
    "Araucaria heterophylla": "Araucariaceae",
    "Calophyllum brasiliense": "Calophyllaceae",
    "Citrus x aurantium": "Rutaceae",
    "Conocarpus erectus": "Combretaceae",
    "Guazuma ulmifolia": "Malvaceae",
    "Hibiscus elatus": "Malvaceae",
    "Hura crepitans": "Euphorbiaceae",
    "Lagerstroemia speciosa": "Lythraceae",
    "Mangifera indica": "Anacardiaceae",
    "Moquilea tomentosa": "Chrysobalanaceae",
    "Swinglea glutinosa": "Rutaceae",
    "Terminalia buceras": "Combretaceae",
    "Terminalia catappa": "Combretaceae",
}

MAX_MATCH_DISTANCE_M = 10.0


def common_for(canon: str, legacy_by_name: dict, fallback: str | None = None) -> str:
    if canon in bv.COMMON_NAMES:
        return bv.COMMON_NAMES[canon]
    legacy = legacy_by_name.get(canon)
    if legacy and legacy.get("common") and legacy["common"] not in BAD_COMMONS:
        return legacy["common"]
    if fallback and fallback.strip():
        return fallback.strip()
    return canon


def canonical_family(canon: str, family: str | None) -> str | None:
    if canon == "Sin identificar":
        return None
    if canon in FAMILY_BY_SPECIES:
        return FAMILY_BY_SPECIES[canon]
    fam = bv.title_family(family) if family else None
    if not fam:
        return None
    return FAMILY_FIXES.get(fam, fam)


def build_legacy_records(legacy_trees: list[dict], legacy_by_name: dict) -> list[dict]:
    records = []
    for feature in legacy_trees:
        props = feature["properties"]
        lon, lat = feature["geometry"]["coordinates"]
        canon, _ = bv.canonical_species(props.get("sp") or "")
        legacy = legacy_by_name.get(canon)
        records.append({
            "sp": canon,
            "cn": common_for(canon, legacy_by_name, props.get("cn")),
            "family": canonical_family(canon, props.get("family") or (legacy or {}).get("family")),
            "form": (legacy or {}).get("form") or props.get("form") or "Tree",
            "origin": (legacy or {}).get("origin") or props.get("origin") or "Unknown",
            "h": props.get("h"),
            "dbh": props.get("dbh"),
            "trunk": props.get("trunk"),
            "estado": "",
            "riesgo": "",
            "emplazamiento": "",
            "barrio": "BARRIO ABAJO",
            "codigo": "",
            "concepto": [],
            "fecha": "2023",
            "lat": round(float(lat), 7),
            "lon": round(float(lon), 7),
            "sector": props.get("sector"),
            "manzana": props.get("manzana"),
            "id": f"BAQ-{props.get('id')}",
            "source": "barrio_abajo_2023",
            "bv_match": None,
        })
    return records


def match_bv_inside(legacy_records: list[dict], bv_inside: list[dict]) -> list[dict]:
    """High-confidence one-to-one matching for metadata enrichment only.

    Rule: same normalized species, mutual nearest neighbour among all records, d <= 10 m,
    clear separation from the second candidate in both directions, and no reuse of ids.
    """
    n = len(legacy_records)
    m = len(bv_inside)
    p23 = [bv.to_m(r["lon"], r["lat"]) for r in legacy_records]
    pbv = [bv.to_m(r["lon"], r["lat"]) for r in bv_inside]

    def two_nearest(point: tuple[float, float], candidates: list[tuple[float, float]]):
        best = (float("inf"), -1)
        second = float("inf")
        x, y = point
        for idx, (cx, cy) in enumerate(candidates):
            d = math.hypot(x - cx, y - cy)
            if d < best[0]:
                second = best[0]
                best = (d, idx)
            elif d < second:
                second = d
        return best, second

    # Nearest two 2023 candidates for each BV point
    bv_near = [two_nearest(pbv[j], p23) for j in range(m)]
    # Nearest two BV candidates for each 2023 point
    p23_near = [two_nearest(p23[i], pbv) for i in range(n)]

    matches = []
    used_legacy = set()
    used_bv = set()
    for j in range(m):
        (d1, i), d2 = bv_near[j]
        if i < 0 or d1 > MAX_MATCH_DISTANCE_M:
            continue
        (e1, j_back), e2 = p23_near[i]
        if j_back != j:
            continue
        if legacy_records[i]["sp"] != bv_inside[j]["sp"]:
            continue
        if not (d2 >= max(d1 + 2.0, 1.5 * d1)):
            continue
        if not (e2 >= max(e1 + 2.0, 1.5 * e1)):
            continue
        if i in used_legacy or j in used_bv or abs(d1 - e1) > 1e-6:
            continue
        used_legacy.add(i)
        used_bv.add(j)
        matches.append({
            "legacy_index": i,
            "bv_index": j,
            "legacy_id": legacy_records[i]["id"],
            "bv_id": f"BV-{bv_inside[j]['fase']}-{bv_inside[j]['n']:05d}",
            "species": legacy_records[i]["sp"],
            "distance_m": round(d1, 2),
            "second_legacy_m": round(d2, 2) if math.isfinite(d2) else None,
            "second_bv_m": round(e2, 2) if math.isfinite(e2) else None,
        })
    return matches


def attach_bv_metadata(legacy_records: list[dict], bv_inside: list[dict], matches: list[dict]) -> None:
    for match in matches:
        rec = legacy_records[match["legacy_index"]]
        source = bv_inside[match["bv_index"]]
        rec["estado"] = source.get("estado") or ""
        rec["riesgo"] = bv.risk_level(source.get("riesgo"))
        rec["emplazamiento"] = source.get("emplazamiento") or ""
        rec["codigo"] = source.get("codigo") or ""
        rec["concepto"] = source.get("concepto") or []
        rec["bv_match"] = {
            "legacy_id": rec["id"],
            "bv_id": match["bv_id"],
            "fase": source["fase"],
            "version": source["version"],
            "n": source["n"],
            "distancia_m": match["distance_m"],
            "metodo": "misma_especie_vecino_mutuo_1a1",
            "estado": source.get("estado"),
            "riesgo": bv.risk_level(source.get("riesgo")),
            "riesgoTexto": source.get("riesgo"),
            "emplazamiento": source.get("emplazamiento"),
            "codigo": source.get("codigo"),
            "concepto": source.get("concepto") or [],
            "altura_bv": source.get("altura"),
            "fecha": source.get("fecha"),
        }


def build_bv_records(bv_rows: list[dict], legacy_by_name: dict) -> list[dict]:
    records = []
    for r in bv_rows:
        existing = legacy_by_name.get(r["sp"])
        records.append({
            "sp": r["sp"],
            "cn": common_for(r["sp"], legacy_by_name, r.get("cn")),
            "family": canonical_family(r["sp"], r.get("family") or (existing or {}).get("family")),
            "form": r.get("form") or (existing or {}).get("form") or "Tree",
            "origin": (existing or {}).get("origin") or "Unknown",
            "h": r.get("altura"),
            "dbh": None,
            "trunk": None,
            "estado": r.get("estado") or "",
            "riesgo": bv.risk_level(r.get("riesgo")),
            "emplazamiento": r.get("emplazamiento") or "",
            "barrio": r.get("barrio") or "",
            "codigo": r.get("codigo") or "",
            "concepto": r.get("concepto") or [],
            "fecha": r.get("fecha") or "",
            "lat": round(float(r["lat"]), 7),
            "lon": round(float(r["lon"]), 7),
            "sector": None,
            "manzana": None,
            "id": f"BV-{r['fase']}-{r['n']:05d}",
            "source": "barranquilla_verde_2026",
            "bv_match": None,
        })
    return records


def main():
    legacy_species_raw = json.loads((LEGACY / "species.json").read_text(encoding="utf-8"))["species"]
    legacy_trees = json.loads((LEGACY / "barrio_abajo_trees.geojson").read_text(encoding="utf-8"))["features"]

    legacy_by_name: dict[str, dict] = {}
    for entry in legacy_species_raw:
        canon, _ = bv.canonical_species(entry["name"])
        legacy_by_name[canon] = {**entry, "name": canon}

    capas = json.loads((RAW_BV / "capas.json").read_text(encoding="utf-8"))
    bv_city, _bv_inside, phase_info = bv.normalize_records(capas)
    bv.enrich(bv_city, legacy_by_name)
    bv_inside = [r for r in bv_city if r["insideBarrio"]]
    bv_outside = [r for r in bv_city if not r["insideBarrio"]]

    legacy_records = build_legacy_records(legacy_trees, legacy_by_name)
    matches = match_bv_inside(legacy_records, bv_inside)
    attach_bv_metadata(legacy_records, bv_inside, matches)
    bv_outside_records = build_bv_records(bv_outside, legacy_by_name)
    records = legacy_records + bv_outside_records

    # QA of the BV-inside -> 2023 enrichment
    qa = {
        "fecha": date.today().isoformat(),
        "regla": "misma especie normalizada + vecino mas cercano mutuo global + d<=10m + margen d2>=max(d+2, 1.5*d) + 1 a 1",
        "bv_dentro_barrio_abajo": len(bv_inside),
        "enlazados": len(matches),
        "sin_enlace": len(bv_inside) - len(matches),
        "parejas": matches,
    }
    (PROCESSED / "bv_inside_matches.json").write_text(json.dumps(qa, ensure_ascii=False, indent=2), encoding="utf-8")

    # Unified species metadata: 2023 catalogue traits/services + BV derived fields.
    derived: dict[str, dict] = {}
    for r in records:
        if r["sp"] == "Sin identificar":
            continue
        d = derived.setdefault(r["sp"], {"family": None, "form": r["form"], "genus": None})
        if d["family"] is None and r["family"]:
            d["family"] = r["family"]
        if d["genus"] is None:
            d["genus"] = r["sp"].split()[0]

    counts = Counter(r["sp"] for r in records)
    species_list: list[dict] = []
    for canon, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        if canon == "Sin identificar":
            continue
        legacy = legacy_by_name.get(canon)
        d = derived.get(canon, {})
        if legacy:
            traits = {k: legacy.get(k) for k in ("origin", "leaf", "growth", "matHeightM", "uses", "uicn", "services")}
            if not traits.get("uses"):
                traits["uses"] = []
            genus = legacy.get("genus") or d.get("genus") or canon.split()[0]
            form = legacy.get("form") or d.get("form") or "Tree"
            model = legacy.get("model") or bv.slugify(canon)
        else:
            traits = {
                "origin": "Unknown",
                "leaf": None,
                "growth": None,
                "matHeightM": None,
                "uses": [],
                "uicn": None,
                "services": None,
            }
            genus = d.get("genus") or canon.split()[0]
            form = d.get("form") or "Tree"
            model = bv.slugify(canon)
        species_list.append({
            "name": canon,
            "slug": bv.slugify(canon),
            "model": model,
            "common": common_for(canon, legacy_by_name),
            "family": canonical_family(canon, (legacy or {}).get("family") or d.get("family")),
            "genus": genus,
            "abundance": int(count),
            "origin": traits["origin"] or "Unknown",
            "form": form,
            "leaf": traits["leaf"],
            "growth": traits["growth"],
            "matHeightM": traits["matHeightM"],
            "uses": traits["uses"],
            "uicn": traits["uicn"],
            "services": traits["services"],
        })

    common_by_sp = {s["name"]: s["common"] for s in species_list}
    common_by_sp["Sin identificar"] = "Sin identificar"
    for r in records:
        r["cn"] = common_by_sp.get(r["sp"], r["cn"])

    # Compact columnar dataset for the map / 3D layer
    def dic(values: list[str]):
        uniq: list[str] = []
        idx: dict[str, int] = {}
        out: list[int] = []
        for v in values:
            if v not in idx:
                idx[v] = len(uniq)
                uniq.append(v)
            out.append(idx[v])
        return uniq, out

    sp_dict, sp_arr = dic([r["sp"] for r in records])
    estado_dict, estado_arr = dic([r["estado"] for r in records])
    riesgo_dict, riesgo_arr = dic([r["riesgo"] for r in records])
    empl_dict, empl_arr = dic([r["emplazamiento"] for r in records])
    barrio_dict, barrio_arr = dic([r["barrio"] for r in records])
    compact = {
        "count": len(records),
        "dict": {
            "sp": sp_dict,
            "estado": estado_dict,
            "riesgo": riesgo_dict,
            "empl": empl_dict,
            "barrio": barrio_dict,
        },
        "lat": [round(r["lat"], 6) for r in records],
        "lon": [round(r["lon"], 6) for r in records],
        "id": [r["id"] for r in records],
        "sp": sp_arr,
        "h": [r["h"] for r in records],
        "dbh": [r["dbh"] for r in records],
        "trunk": [r["trunk"] for r in records],
        "estado": estado_arr,
        "riesgo": riesgo_arr,
        "empl": empl_arr,
        "barrio": barrio_arr,
    }

    # Unified stats
    identified_count = sum(1 for r in records if r["sp"] != "Sin identificar")
    unidentified_count = len(records) - identified_count
    heights = [r["h"] for r in records if isinstance(r["h"], (int, float))]
    dbhs = [r["dbh"] for r in records if isinstance(r["dbh"], (int, float))]
    coords = Counter((round(r["lat"], 6), round(r["lon"], 6)) for r in records)
    form_by_sp = {s["name"]: s["form"] for s in species_list}
    forms = Counter(form_by_sp.get(r["sp"], "Tree") for r in records)
    estado_counter = Counter(r["estado"] or "Sin dato" for r in records)
    riesgo_counter = Counter(r["riesgo"] or "sin_dato" for r in records)
    empl_counter = Counter(r["emplazamiento"] or "Sin dato" for r in records)
    stats = {
        "fuente": "Censo total de Arbolado Abierto BAQ",
        "individuals": len(records),
        "identified": identified_count,
        "unidentified": unidentified_count,
        "species": len(species_list),
        "genera": len({s["genus"] for s in species_list if s["genus"]}),
        "families": len({s["family"] for s in species_list if s["family"]}),
        "native": sum(1 for s in species_list if s["origin"] == "Native"),
        "exotic": sum(1 for s in species_list if s["origin"] == "Exotic"),
        "forms": dict(forms),
        "estado": dict(estado_counter),
        "riesgo": dict(riesgo_counter),
        "emplazamiento": dict(empl_counter),
        "altura": {
            "min": min(heights) if heights else None,
            "max": max(heights) if heights else None,
            "mediana": statistics.median(heights) if heights else None,
        },
        "dap": {
            "registros": len(dbhs),
            "min": min(dbhs) if dbhs else None,
            "max": max(dbhs) if dbhs else None,
            "mediana": statistics.median(dbhs) if dbhs else None,
        },
        "coordenadasDuplicadas": {
            "grupos": sum(1 for v in coords.values() if v > 1),
            "arboles": sum(v for v in coords.values() if v > 1),
            "maxGrupo": max(coords.values()) if coords else 0,
        },
        "fuentes": {
            "barrio_abajo_2023": len(legacy_records),
            "barranquilla_verde_2026_incluidos": len(bv_outside_records),
            "barranquilla_verde_2026_excluidos_barrio_abajo": len(bv_inside),
            "barrio_abajo_enriquecidos_con_bv": len(matches),
        },
        "topSpecies": [
            {"name": s["name"], "common": s["common"], "count": s["abundance"], "form": s["form"]}
            for s in species_list[:12]
        ],
    }

    # Coverage enclosure + gradient mask from the full unified cloud (robust to isolated outliers)
    all_points = [bv.to_m(r["lon"], r["lat"]) for r in records]
    enclosure_m, dropped = bv.coverage_enclosure(all_points)
    mask_nodes = bv.write_gradient_mask(enclosure_m, MASK_OUT)
    area_ha = round(enclosure_m.area / 10000, 1)

    meta = {
        "nombre": "Censo total de Arbolado Abierto BAQ",
        "descripcion": "Registro unificado de árboles urbanos de Barranquilla: censo Barrio Abajo 2023 + censo Barranquilla Verde Fases 1 y 2 (2026-10).",
        "fuentes": [
            {
                "nombre": "Censo Barrio Abajo 2023",
                "referencia": "genbiodiv/BarrioAbajoTrees_v4",
                "url": "https://github.com/genbiodiv/BarrioAbajoTrees_v4",
                "registros": len(legacy_records),
            },
            {
                "nombre": "Censo arbóreo Barranquilla Verde 2026 (Fases 1 y 2)",
                "referencia": "EPA Barranquilla Verde - Observatorio Ambiental",
                "url": "https://observatorio.barranquillaverde.gov.co/maps",
                "registros": len(bv_city),
            },
        ],
        "generado": date.today().isoformat(),
        "fasesBarranquillaVerde": phase_info,
        "integracion": {
            "georreferenciaBarrioAbajo": "Censo Barrio Abajo 2023 (1.256 registros); los BV interiores no se añaden como árboles",
            "bvDentroBarrioAbajoExcluidos": len(bv_inside),
            "bvFueraBarrioAbajoIncluidos": len(bv_outside_records),
            "barrioAbajoEnriquecidosConBV": len(matches),
            "criterioEnriquecimiento": qa["regla"],
        },
        "conteos": {
            "total": len(records),
            "identificados": identified_count,
            "sinIdentificar": unidentified_count,
            "especies": len(species_list),
        },
        "cobertura": {
            "areaHa": area_ha,
            "puntosAtipicosExcluidos": dropped,
            "partes": len(enclosure_m.geoms) if enclosure_m.geom_type == "MultiPolygon" else 1,
            "archivoMascara": "context/mask_fuera_cobertura.geojson",
        },
        "archivos": {
            "trees": "public/censo/trees.json",
            "species": "public/censo/species.json",
            "stats": "public/censo/stats.json",
            "meta": "public/censo/meta.json",
        },
    }

    def write_json(name: str, obj):
        text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        (OUT / name).write_text(text, encoding="utf-8")
        print(f"  {name:20s} {len(text) / 1024:8.1f} KB")

    print(
        f"Registro unificado: {len(records)} árboles; identificados {identified_count}; sin identificar {unidentified_count}; "
        f"BAQ 2023 {len(legacy_records)} (enriquecidos {len(matches)}); BV fuera {len(bv_outside_records)}"
    )
    print(f"Catálogo: {len(species_list)} especies; familias {stats['families']}; área cobertura {area_ha} ha; atípicos excluidos {dropped}; máscara {mask_nodes} nodos")
    write_json("trees.json", compact)
    write_json("species.json", {"species": species_list})
    write_json("stats.json", stats)
    write_json("meta.json", meta)

    # Full normalized JSONL (input for future DB/D1/WASM experiments; not served)
    jsonl = PROCESSED / "arbolado_abierto.jsonl"
    with jsonl.open("w", encoding="utf-8") as fh:
        for r in records:
            fh.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"  jsonl               {jsonl.stat().st_size / 1024:8.1f} KB ({jsonl.name})")

    # ---------------- validation gates ----------------
    assert len(records) == 38519, len(records)
    assert len(legacy_records) == 1256, len(legacy_records)
    assert len(bv_outside_records) == 37263, len(bv_outside_records)
    assert len(bv_inside) == 893, len(bv_inside)
    assert identified_count == 38483 and unidentified_count == 36
    assert len(species_list) == 178
    assert compact["count"] == len(records)
    assert len(compact["lat"]) == len(compact["lon"]) == len(compact["id"]) == len(compact["sp"]) == len(records)
    assert sum(s["abundance"] for s in species_list) == identified_count
    assert all(s["common"] and s["form"] and s["family"] and s["genus"] for s in species_list)
    assert all(r["cn"] for r in records)
    assert all(r["sp"] in common_by_sp for r in records)
    assert len({r["id"] for r in records}) == len(records)

    # 2023 identity and coordinates remain exactly those of the source (same order)
    for idx, (feature, rec) in enumerate(zip(legacy_trees, legacy_records)):
        lon, lat = feature["geometry"]["coordinates"]
        assert rec["id"] == f"BAQ-{feature['properties']['id']}"
        assert abs(rec["lon"] - round(float(lon), 7)) < 1e-9 and abs(rec["lat"] - round(float(lat), 7)) < 1e-9
        assert rec["source"] == "barrio_abajo_2023"
    # No BV-inside id may appear as an independent tree
    bv_inside_ids = {f"BV-{r['fase']}-{r['n']:05d}" for r in bv_inside}
    assert not (bv_inside_ids & {r["id"] for r in records})
    # Matches: unique ids, same species, distance limit, unique enrichment
    assert len(matches) == 33, len(matches)
    assert len({m["legacy_id"] for m in matches}) == len(matches)
    assert len({m["bv_id"] for m in matches}) == len(matches)
    assert all(m["distance_m"] <= MAX_MATCH_DISTANCE_M for m in matches)
    enriched = [r for r in legacy_records if r["bv_match"]]
    assert len(enriched) == len(matches)
    assert all(r["riesgo"] and r["emplazamiento"] for r in enriched)
    # One canonical family per identified species
    fams_by_sp = defaultdict(set)
    for r in records:
        if r["sp"] != "Sin identificar":
            assert r["family"], f"Sin familia: {r['sp']}"
            fams_by_sp[r["sp"]].add(r["family"])
    assert all(len(v) == 1 for v in fams_by_sp.values()), {k: v for k, v in fams_by_sp.items() if len(v) > 1}
    # 132 BV records tagged BARRIO ABAJO outside the polygon must remain
    outside_baq_label = sum(1 for r in bv_outside if (r.get("barrio") or "").strip().upper() == "BARRIO ABAJO")
    assert outside_baq_label == 132, outside_baq_label
    assert MASK_OUT.exists()
    print("OK validaciones")


if __name__ == "__main__":
    main()
