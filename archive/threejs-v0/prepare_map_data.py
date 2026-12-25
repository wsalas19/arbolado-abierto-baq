"""Build the compact map payloads in public/data/ from data/raw/.

Outputs:
  meta.json          totals, origin, bounds, catalogues, label points
  trees.bin          ABQ3 binary: 32-byte header + 12 bytes per tree
  localidades.json   5 official localidad polygons (world metres)
  barrios.json       191 barrio polygons (world metres)
  vial.json          street centrelines (polylines, world metres)
  contexto.json      manzana blocks with a height derived from Construcción
"""

from __future__ import annotations

import glob
import gzip
import json
import math
import struct
from collections import Counter
from pathlib import Path

import geopandas as gpd
import numpy as np
from shapely.geometry import MultiPolygon, Polygon
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "public" / "data"
OUT.mkdir(parents=True, exist_ok=True)

LAT0 = 10.99
LON0 = -74.82
M_PER_DEG_LAT = 110_574.0
M_PER_DEG_LON = math.cos(math.radians(LAT0)) * 111_320.0

LOCALIDAD_NAMES = {
    "01": "Riomar",
    "02": "Norte - Centro Histórico",
    "03": "Suroccidente",
    "04": "Suroriente",
    "05": "Metropolitana",
}
LOCALIDAD_ORDER = ["01", "02", "03", "04", "05"]

SILUETAS = [
    ("globosa", "Copa globosa densa"),
    ("paraguas", "Copa paraguas extendida"),
    ("columnar", "Copa columnar"),
    ("abierta", "Copa abierta irregular"),
    ("xerofita", "Copa xerófita baja"),
    ("palma", "Palma"),
]


def to_world(lon, lat):
    return (lon - LON0) * M_PER_DEG_LON, -(lat - LAT0) * M_PER_DEG_LAT


def world_rings(geom, ndigits=1):
    """GeoJSON geometry (WGS84) -> list of polygons (exterior + holes) in world metres."""
    if geom is None or geom.is_empty:
        return []
    geoms = list(geom.geoms) if isinstance(geom, (MultiPolygon,)) or geom.geom_type == "GeometryCollection" else [geom]
    rings = []
    for poly in geoms:
        if not isinstance(poly, Polygon) or poly.is_empty:
            continue
        ext = [list(to_world(x, y)) for x, y in poly.exterior.coords]
        holes = [[list(to_world(x, y)) for x, y in r.coords] for r in poly.interiors]
        rings.append({
            "outer": [[round(x, ndigits), round(z, ndigits)] for x, z in ext],
            "holes": [[[round(x, ndigits), round(z, ndigits)] for x, z in h] for h in holes],
        })
    return rings


def lab_point(geom):
    p = geom.representative_point()
    x, z = to_world(p.x, p.y)
    return [round(x, 1), round(z, 1)]


def gz_len(path: Path) -> int:
    return len(gzip.compress(path.read_bytes(), compresslevel=9))


def silueta_index(objectid: int) -> int:
    # Knuth multiplicative hash -> stable, spread over the inventory ids.
    return ((objectid * 2654435761) & 0xFFFFFFFF) % len(SILUETAS)


def write_json(name: str, obj) -> None:
    path = OUT / name
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  {name:18s} {path.stat().st_size/1024:8.1f} KB raw  {gz_len(path)/1024:8.1f} KB gz")


# --------------------------------------------------------------------------- trees
def build_trees():
    print("trees")
    fc = json.loads((RAW / "arboles.geojson").read_text(encoding="utf-8"))
    feats = fc["features"]

    names = sorted({(f["properties"].get("nombre_barrio") or "").strip() for f in feats} - {""})
    barrio_idx = {n: i + 1 for i, n in enumerate(names)}  # 0 = sin barrio
    barrios = ["Sin barrio registrado"] + names

    xs = np.empty(len(feats), dtype=np.float64)
    zs = np.empty(len(feats), dtype=np.float64)
    ids = np.empty(len(feats), dtype=np.uint32)
    bidx = np.empty(len(feats), dtype=np.uint16)
    lidx = np.empty(len(feats), dtype=np.uint8)
    sidx = np.empty(len(feats), dtype=np.uint8)

    loc_counts = Counter()
    loc_names = {}
    by_loc = {c: 0 for c in LOCALIDAD_ORDER}
    by_loc[None] = 0
    sil_counts = Counter()
    top_barrios = Counter()
    no_barrio = 0

    for i, f in enumerate(feats):
        p = f["properties"]
        lon, lat = f["geometry"]["coordinates"][:2]
        x, z = to_world(lon, lat)
        xs[i], zs[i] = x, z
        oid = int(p["objectid"])
        ids[i] = oid
        name = (p.get("nombre_barrio") or "").strip()
        if name:
            bidx[i] = barrio_idx[name]
            top_barrios[name] += 1
        else:
            bidx[i] = 0
            no_barrio += 1
        code = p.get("localidad")
        code = str(code) if code is not None else None
        if code in LOCALIDAD_NAMES:
            lidx[i] = LOCALIDAD_ORDER.index(code)
            by_loc[code] += 1
        else:
            lidx[i] = 5
            by_loc[None] += 1
        s = silueta_index(oid)
        sidx[i] = s
        sil_counts[s] += 1

        if code in LOCALIDAD_NAMES and code not in loc_names:
            loc_names[code] = LOCALIDAD_NAMES[code]

    min_x, max_x = float(xs.min()) - 50, float(xs.max()) + 50
    min_z, max_z = float(zs.min()) - 50, float(zs.max()) + 50

    header = struct.pack("<4sHHIffff", b"ABQ3", 1, 12, len(feats), min_x, max_x, min_z, max_z)
    header += b"\x00" * (32 - len(header))
    rec = np.empty(len(feats), dtype=np.dtype([
        ("x", "<u2"), ("z", "<u2"), ("id", "<u4"), ("barrio", "<u2"), ("loc", "u1"), ("sil", "u1"),
    ]))
    rec["x"] = np.round((xs - min_x) / (max_x - min_x) * 65535).astype(np.uint16)
    rec["z"] = np.round((zs - min_z) / (max_z - min_z) * 65535).astype(np.uint16)
    rec["id"] = ids
    rec["barrio"] = bidx
    rec["loc"] = lidx
    rec["sil"] = sidx

    path = OUT / "trees.bin"
    path.write_bytes(header + rec.tobytes())
    print(f"  {'trees.bin':18s} {path.stat().st_size/1024:8.1f} KB raw  {gz_len(path)/1024:8.1f} KB gz  ({len(feats)} trees)")

    localidades = []
    for i, code in enumerate(LOCALIDAD_ORDER):
        localidades.append({
            "code": code, "name": LOCALIDAD_NAMES[code], "count": by_loc[code],
        })
    localidades.append({"code": None, "name": "Sin localidad registrada", "count": by_loc[None]})

    meta = {
        "version": 1,
        "year": 2017,
        "totalTrees": len(feats),
        "origin": {"lat": LAT0, "lon": LON0, "mPerDegLat": M_PER_DEG_LAT, "mPerDegLon": round(M_PER_DEG_LON, 3)},
        "bounds": {"minX": round(min_x, 2), "maxX": round(max_x, 2), "minZ": round(min_z, 2), "maxZ": round(max_z, 2)},
        "localidades": localidades,
        "barrios": barrios,
        "siluetas": [{"id": a, "name": b} for a, b in SILUETAS],
        "siluetaCounts": [sil_counts[i] for i in range(len(SILUETAS))],
        "topBarrios": top_barrios.most_common(25),
        "noBarrio": no_barrio,
    }
    return meta


# ------------------------------------------------------------------ geometry layers
def build_localidades(meta):
    print("localidades")
    gdf = gpd.read_file(RAW / "miciudad_localidades.geojson")
    gdf = gdf.to_crs(4326)
    out = []
    for _, row in gdf.iterrows():
        code = str(row["identificador"]).zfill(2)
        geom = make_valid(row.geometry).simplify(0.00005, preserve_topology=True)  # ~5 m
        entry = {
            "code": code,
            "name": LOCALIDAD_NAMES.get(code, str(row.get("nombre", code))),
            "label": lab_point(geom),
            "polygons": world_rings(geom, 1),
        }
        out.append(entry)
    # attach label points to meta.localidades too
    by_code = {e["code"]: e for e in out}
    for loc in meta["localidades"]:
        if loc["code"] in by_code:
            loc["label"] = by_code[loc["code"]]["label"]
    write_json("localidades.json", {"localidades": out})
    return out


def build_barrios():
    print("barrios")
    gdf = gpd.read_file(RAW / "barrios.geojson").to_crs(4326)
    out = []
    for _, row in gdf.iterrows():
        geom = row.geometry
        if geom is None or geom.is_empty:
            continue
        geom = make_valid(geom).simplify(0.00007, preserve_topology=True)  # ~8 m
        out.append({
            "name": (row.get("nombre_barrio") or "Sin nombre").strip(),
            "code": row.get("localidad") if pd_notna(row.get("localidad")) else None,
            "label": lab_point(geom),
            "polygons": world_rings(geom, 1),
        })
    write_json("barrios.json", {"barrios": out})


VIA_WIDTHS = {
    "Autopista": 16.0,
    "Circunvalar": 14.0,
    "Avenida": 12.0,
    "Avenida_Calle": 11.0,
    "Avenida_Carrera": 11.0,
    "Carrera": 7.0,
    "Calle": 7.0,
    "Diagonal": 6.0,
    "Transversal": 6.0,
    "Via": 6.0,
    "Via_Rural": 5.0,
}


def build_vial():
    print("vial")
    gdf = gpd.read_file(RAW / "miciudad_vial.geojson").to_crs(4326)
    lines = []
    total_pts = 0
    for _, row in gdf.iterrows():
        geom = row.geometry
        if geom is None or geom.is_empty:
            continue
        width = VIA_WIDTHS.get(str(row.get("tipo_via")), 6.0)
        geom = geom.simplify(0.00004, preserve_topology=False)  # ~4 m
        parts = list(geom.geoms) if geom.geom_type == "MultiLineString" else [geom]
        for part in parts:
            pts = [to_world(x, y) for x, y in part.coords]
            if len(pts) < 2:
                continue
            flat = []
            prev = None
            for x, z in pts:
                q = (round(x, 1), round(z, 1))
                if q == prev:
                    continue
                flat.extend([q[0], q[1]])
                prev = q
            if len(flat) >= 4:
                lines.append({"w": width, "p": flat})
                total_pts += len(flat) // 2
    write_json("vial.json", {"lines": lines})
    print(f"    {len(lines)} polylines, {total_pts} points")


def pd_notna(v):
    try:
        return v is not None and not (isinstance(v, float) and math.isnan(v))
    except Exception:
        return False


def load_valid_construction():
    """Read the MiCiudad Construcción parts, dropping degenerate/download-broken geometry."""
    parts = sorted(glob.glob(str(RAW / "miciudad_construccion_parte*.geojson")))
    if not parts:
        return None
    import pandas as pd

    frames = []
    for p in parts:
        g = gpd.read_file(p)
        g = g[g.geometry.notna() & ~g.geometry.is_empty]
        if len(g):
            frames.append(g[["altura_total_construccion", "geometry"]])
    if not frames:
        return None
    cons = gpd.GeoDataFrame(pd.concat(frames, ignore_index=True), crs="EPSG:4326").to_crs(9377)
    cons["geometry"] = cons.geometry.make_valid()
    cons["area"] = cons.geometry.area
    cons = cons[cons["area"] > 4.0].copy()
    print(f"    construcción: {len(cons)} huellas válidas (área > 4 m²)")
    if len(cons) < 5000:
        print("    geometrías degeneradas o incompletas -> fallback a manzanas con altura uniforme")
        return None
    cons["altura"] = np.clip(
        np.nan_to_num(cons["altura_total_construccion"].astype(float), nan=3.0), 3.0, 60.0
    )
    return cons


def build_contexto():
    """Built massing from the actual construction footprints.

    Footprints are buffered (to join row houses), unioned per manzana, reduced to the
    largest built cluster (convex hull + simplify) and extruded with the area-weighted
    mean height of its buildings. Empty lots and baldíos stay as bare ground.
    """
    print("contexto (masas construidas desde Construcción)")
    mz = gpd.read_file(RAW / "estrato_manzanas_ciudad.geojson").to_crs(9377)
    mz["geometry"] = mz.geometry.make_valid()
    mz = mz[~mz.geometry.is_empty].reset_index(drop=True)

    cons = load_valid_construction()
    out = []
    if cons is None:
        # Fallback: manzanas de estrato 1-6 con altura uniforme (solo si falta la capa 310)
        keep = mz["estratificacion"].astype(str).isin(["1", "2", "3", "4", "5", "6"])
        mz_keep = mz[keep].to_crs(4326)
        for i in np.where(keep.to_numpy())[0]:
            geom = mz_keep.geometry.iloc[i].simplify(0.000055, preserve_topology=True)
            rings = world_rings(geom, 0)
            if not rings:
                continue
            out.append({
                "h": 4.0,
                "localidad": None if not pd_notna(mz["localidad"].iloc[i]) else mz["localidad"].iloc[i],
                "polygons": rings,
            })
        write_json("contexto.json", {"mode": "manzanas con altura uniforme", "manzanas": out})
        return

    pts = gpd.GeoDataFrame(geometry=cons.geometry.representative_point(), crs=9377)
    joined = gpd.sjoin(pts, mz[["geometry"]], how="left", predicate="within")
    joined = joined[~joined.index.duplicated(keep="first")]
    cons["mz"] = joined["index_right"].reindex(cons.index).values
    cons = cons[cons["mz"].notna()].copy()
    cons["mz"] = cons["mz"].astype(int)
    cons["w_alt"] = cons["altura"] * cons["area"]
    agg = cons.groupby("mz").agg(w_alt=("w_alt", "sum"), area=("area", "sum"))
    print(f"    huellas asignadas a {cons['mz'].nunique()} manzanas")

    # Buffer to join adjacent row houses, then union inside each manzana.
    buffered = cons.geometry.buffer(2.4)
    unions = buffered.groupby(cons["mz"].to_numpy()).apply(lambda s: s.union_all())

    rows = []
    polys_utm = []
    for mzid, u in unions.items():
        if u.is_empty:
            continue
        parts = list(u.geoms) if u.geom_type == "MultiPolygon" else [u]
        parts = [p for p in parts if p.area >= 350.0]
        if not parts:
            continue
        # Convex hull of the built cluster keeps the massing clean and low-poly.
        p = max(parts, key=lambda q: q.area).convex_hull.simplify(7.0, preserve_topology=True)
        if p.geom_type != "Polygon" or p.is_empty or p.area < 300.0:
            continue
        h = float(np.clip(agg.loc[mzid, "w_alt"] / max(agg.loc[mzid, "area"], 1.0), 3.0, 24.0))
        loc = mz["localidad"].iloc[int(mzid)]
        rows.append({"h": round(h, 1), "localidad": None if not pd_notna(loc) else str(loc)})
        polys_utm.append(p)

    polys_wgs = gpd.GeoSeries(polys_utm, crs=9377).to_crs(4326)
    for meta_row, geom in zip(rows, polys_wgs):
        rings = world_rings(geom, 0)
        if rings:
            out.append({"h": meta_row["h"], "localidad": meta_row["localidad"], "polygons": rings})

    print(f"    masas construidas: {len(out)} manzanas con volumen")
    write_json("contexto.json", {"mode": "masas construidas (huellas de Construcción)", "manzanas": out})


def build_smoke_checks(meta):
    print("checks")
    assert meta["totalTrees"] == 78819, meta["totalTrees"]
    counts = [l["count"] for l in meta["localidades"]]
    assert sum(counts) == meta["totalTrees"], counts
    print("  trees:", meta["totalTrees"], "localidades:", [(l["name"], l["count"]) for l in meta["localidades"]])
    print("  siluetas:", meta["siluetaCounts"])


def main():
    meta = build_trees()
    build_localidades(meta)
    build_barrios()
    build_vial()
    build_contexto()
    write_json("meta.json", meta)
    build_smoke_checks(meta)


if __name__ == "__main__":
    main()
