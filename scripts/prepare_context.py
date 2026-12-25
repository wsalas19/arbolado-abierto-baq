"""Context overlays for the Barrio Abajo pilot (MapLibre / GeoJSON WGS84).

Reads raw layers from data/raw/ (copied from green-bq and MiCiudad) and writes compact
GeoJSON files to public/context/.
"""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import geopandas as gpd
from shapely.geometry import box, mapping

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "public" / "context"
OUT.mkdir(parents=True, exist_ok=True)
CRS_M = 9377


def round_coords(obj, nd=6):
    if isinstance(obj, float):
        return round(obj, nd)
    if isinstance(obj, (list, tuple)):
        return [round_coords(v, nd) for v in obj]
    return obj


def clean_geom(g, tol_m: float = 2.0):
    if g is None or g.is_empty:
        return None
    g = g.buffer(0) if not g.is_valid else g
    if tol_m > 0:
        g = g.simplify(tol_m, preserve_topology=True)
    return g if not g.is_empty else None


def write_fc(name: str, features: list[dict]):
    path = OUT / name
    payload = {"type": "FeatureCollection", "features": features}
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text, encoding="utf-8")
    gz = len(gzip.compress(text.encode("utf-8"), 9))
    print(f"  {name:24s} {len(features):4d} features  {path.stat().st_size/1024:7.1f} KB raw  {gz/1024:6.1f} KB gz")


def to_features(gdf: gpd.GeoDataFrame, tol_m: float, props_fn):
    gdf = gdf.to_crs(CRS_M).copy()
    gdf["geometry"] = gdf.geometry.apply(lambda g: clean_geom(g, tol_m))
    gdf = gdf[gdf.geometry.notna()].to_crs(4326)
    feats = []
    for _, row in gdf.iterrows():
        feats.append({
            "type": "Feature",
            "properties": props_fn(row),
            "geometry": round_coords(mapping(row.geometry), 6),
        })
    return feats


def main():
    barrios = gpd.read_file(RAW / "barrios.geojson").to_crs(CRS_M)
    ba = barrios[barrios["nombre_barrio"].str.strip().str.lower() == "barrio abajo"]
    if ba.empty:
        raise SystemExit("Barrio Abajo no encontrado en barrios.geojson")
    ba_geom = ba.geometry.union_all()

    loc = gpd.read_file(RAW / "miciudad_localidades.geojson").to_crs(CRS_M)
    loc02 = loc[loc["identificador"] == "02"].geometry.union_all()
    zone = loc02.buffer(250)  # localidad Norte - Centro Histórico + margen

    print("contexto Barrio Abajo / Norte - Centro Histórico")
    # Barrio Abajo boundary
    feats = to_features(ba, 2.0, lambda r: {"nombre": "Barrio Abajo", "localidad": "Norte - Centro Histórico"})
    write_fc("barrio_abajo.geojson", feats)

    # Gray-out mask with a soft edge: concentric bands outside Barrio Abajo get
    # progressively more opacity with distance from the neighbourhood.
    world_m = gpd.GeoSeries([box(-75.8, 10.0, -73.8, 12.0)], crs=4326).to_crs(CRS_M).iloc[0]
    edges = [0, 25, 55, 95, 145, 210, 290, 390, 520, 700, 950]
    opacities = [0.06, 0.11, 0.17, 0.24, 0.31, 0.38, 0.44, 0.49, 0.52, 0.55]
    mask_feats = []
    prev = ba_geom
    for i, op in enumerate(opacities):
        outer = ba_geom.buffer(edges[i + 1], quad_segs=8)
        band = outer.difference(prev).simplify(2.0, preserve_topology=True)
        band_wgs = gpd.GeoSeries([band], crs=CRS_M).to_crs(4326).iloc[0]
        mask_feats.append({
            "type": "Feature",
            "properties": {"capa": "fuera_barrio", "op": op, "banda": i + 1},
            "geometry": round_coords(mapping(band_wgs), 6),
        })
        prev = outer
    beyond = world_m.difference(prev).simplify(5.0, preserve_topology=True)
    beyond_wgs = gpd.GeoSeries([beyond], crs=CRS_M).to_crs(4326).iloc[0]
    mask_feats.append({
        "type": "Feature",
        "properties": {"capa": "fuera_barrio", "op": 0.55, "banda": len(opacities) + 1},
        "geometry": round_coords(mapping(beyond_wgs), 6),
    })
    write_fc("mask_fuera_barrio.geojson", mask_feats)

    # Green areas: official EPE registry + green corridors intersecting localidad 02
    verde = []
    ep = gpd.read_file(RAW / "espacio_publico.geojson").to_crs(CRS_M)
    ep = ep[ep.intersects(zone)].copy()
    ep["geometry"] = ep.geometry.intersection(zone)
    verde += to_features(ep, 2.5, lambda r: {
        "capa": "Espacio público",
        "nombre": (str(r.get("nombre_espacio")).strip() if r.get("nombre_espacio") else "Espacio público"),
        "tipo": str(r.get("tipo_espacio") or "").strip(),
        "barrio": str(r.get("barrio") or "").strip(),
    })
    cv = gpd.read_file(RAW / "corredores-verdes.geojson").to_crs(CRS_M)
    cv = cv[cv.intersects(zone)].copy()
    cv["geometry"] = cv.geometry.intersection(zone)
    verde += to_features(cv, 2.5, lambda r: {
        "capa": "Corredor verde",
        "nombre": (str(r.get("nombre")).strip() if r.get("nombre") else "Corredor verde"),
        "tipo": str(r.get("categoria") or "").strip(),
        "barrio": "",
    })
    write_fc("verde.geojson", verde)

    # Water bodies intersecting the localidad (+ margin)
    agua = gpd.read_file(RAW / "cuerpos-de-agua.geojson").to_crs(CRS_M)
    agua = agua[agua.intersects(zone)].copy()
    agua["geometry"] = agua.geometry.intersection(zone)
    feats = to_features(agua, 3.0, lambda r: {
        "nombre": (str(r.get("nombre")).strip() if r.get("nombre") else "Cuerpo de agua"),
    })
    write_fc("agua.geojson", feats)

    # Pilot summary used by the UI
    ba_area_ha = round(float(ba_geom.area) / 10_000.0, 1)
    meta = {
        "barrio": "Barrio Abajo",
        "localidad": "Norte - Centro Histórico",
        "areaHa": ba_area_ha,
        "verde": len(verde),
        "agua": len(agua),
    }
    path = OUT / "meta.json"
    path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(" ", meta)


if __name__ == "__main__":
    main()
