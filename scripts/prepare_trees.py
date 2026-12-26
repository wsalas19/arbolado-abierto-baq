"""Barrio Abajo tree census -> compact GeoJSON + species catalogue.

Input: data/raw/barrio_abajo/Data_S1_Barrio_Abajo_tree_inventory.xlsx
       (genbiodiv/BarrioAbajoTrees_v4, census 2023)
Outputs in data/processed/barrio_abajo_2023/ (insumo intermedio del ETL unificado):
  barrio_abajo_trees.geojson   1.256 points (WGS84) with species + traits
  species.json                 81-species catalogue (abundance, form, origin, ...)
  stats.json                   summary

Run with: uv run --with openpyxl --with pandas --with geopandas python scripts/prepare_trees.py
"""

from __future__ import annotations

import gzip
import json
import math
from collections import Counter
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "barrio_abajo"
OUT = ROOT / "data" / "processed" / "barrio_abajo_2023"
OUT.mkdir(parents=True, exist_ok=True)
XLSX = RAW / "Data_S1_Barrio_Abajo_tree_inventory.xlsx"

# The workbook writes accented common names with an 'x' (encoding glitch).
COMMON_FIX = {
    "Anacardium occidentale": "Marañón",
    "Annona muricata": "Guanábana",
    "Annona squamosa": "Capulín",
    "Artocarpus altilis": "Árbol del pan",
    "Delonix regia": "Framboyán de Madagascar",
    "Gardenia jasminoides": "Gardenia asiática",
    "Guaiacum officinale": "Guayacán negro",
    "Guazuma ulmifolia": "Guásima",
    "Leucaena leucocephala": "Tepeguaje dormilón",
    "Plectrocarpa arborea": "Guayacán de bola",
    "Plumeria alba": "Alhelí blanco",
    "Plumeria rubra": "Cacalosúchil",
    "Plumeria obtusa": "Frangipani blanco",
    "Pseudobombax septenatum": "Ceibo barrigón",
    "Sterculia apetala": "Castaño tropical",
    "Thespesia populnea": "Clemón",
    "Pithecellobium dulce": "Guamúchil",
    "Eucalyptus globulus": "Eucalipto",
    "Dypsis lutescens": "Palma areca",
    "Wodyetia bifurcata": "Palma cola de zorro",
    "Washingtonia robusta": "Palmera de abanico",
    "Roystonea oleracea": "Palmera real",
    "Roystonea regia": "Palmera real",
}
# Group-level labels from the workbook are not real common names.
GENERIC_COMMONS = {
    "Magnolias, margaritas y parientes (dicotiledxneas)",
    "Leguminosas",
    "Plantas con flores",
    "Palmas o palmeras",
    "Palmeras botella",
    "Higueras, amates y parientes",
    "cipreses, ahuehuetes, secuoyas y parientes",
    "Hibiscos, flor de jamaica, tulipanes chinos y parientes",
    "guxsimo y parientes",
    "Cxtricos",
    "Alcaparras y parientes",
    "Cacalosxchil y parientes",
}
COMMON_EXTRA = {
    "Cassia fistula": "Lluvia de oro",
    "Hibiscus x archeri": "Hibisco",
    "Ficus aurea": "Higuerón",
    "Conocarpus erectus": "Mangle plateado",
    "Tecoma stans": "Sauco amarillo",
    "Copernicia tectorum": "Palma de cera",
    "Platycladus orientalis": "Árbol de la vida",
}


def clean_common(species: str, raw: str | float | None) -> str | None:
    if species in COMMON_EXTRA:
        return COMMON_EXTRA[species]
    if not isinstance(raw, str):
        return None
    raw = raw.strip()
    if not raw or raw in GENERIC_COMMONS:
        return None
    return COMMON_FIX.get(species, raw)


def clean_species_name(s: str) -> str:
    return " ".join(str(s).strip().split())


def main():
    indiv = pd.read_excel(XLSX, sheet_name="ArbolesIndividuales_OK")
    traits = pd.read_excel(XLSX, sheet_name="CaracteristicasEspecies")
    print(f"inventario: {len(indiv)} individuos; {len(traits)} especies")

    per = gpd.read_file(RAW / "spatial" / "Perimetro del Barrio abajo.shp").to_crs(4326)
    per_utm = per.to_crs(32618)
    per_geom = per.geometry.union_all()
    per_geom_utm = per_utm.geometry.union_all()

    pts = gpd.GeoDataFrame(
        indiv.copy(),
        geometry=gpd.points_from_xy(indiv["X"], indiv["Y"]),
        crs=4326,
    ).to_crs(32618)
    inside = pts.within(per_geom_utm).to_numpy()
    dist_out = np.where(inside, 0.0, pts.distance(per_geom_utm).to_numpy())
    print(f"dentro del perímetro: {int(inside.sum())}/{len(pts)}; fuera: {int((~inside).sum())} (máx {dist_out.max():.2f} m)")

    # Species catalogue
    sp_df = traits.copy()
    sp_df["Species_name"] = sp_df["Species_name"].map(clean_species_name)
    common_by_sp: dict[str, str | None] = {}
    family_by_sp: dict[str, str] = {}
    genus_by_sp: dict[str, str] = {}
    for _, row in indiv.iterrows():
        s = clean_species_name(row["Species_name"])
        family_by_sp.setdefault(s, str(row.get("Family") or "").strip())
        genus_by_sp.setdefault(s, str(row.get("Genus") or "").strip())
        if s not in common_by_sp or common_by_sp[s] is None:
            common_by_sp[s] = clean_common(s, row.get("common_nam"))

    def slugify(name: str) -> str:
        import re
        import unicodedata

        s = unicodedata.normalize("NFD", name).encode("ascii", "ignore").decode("ascii")
        return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_")

    def split_values(v) -> list[str]:
        if pd.isna(v):
            return []
        return [x.strip() for x in str(v).replace(";", ",").split(",") if x.strip()]

    POLLINATORS_ES = {
        "bat": "Murciélagos",
        "insect": "Insectos y abejas",
        "wind": "Viento",
        "aves": "Aves",
    }
    DISPERSAL_ES = {
        "fauna": "Fauna (aves y mamíferos)",
        "wind": "Viento",
        "water": "Agua",
        "explosive": "Explosión del fruto",
    }
    LEAF_ES = {
        "evergreen": "Perenne",
        "semideciduous": "Semicaducifolio",
        "deciduous": "Caducifolio",
    }

    def derive_services(row, uses: list[str], form: str, origin: str, leaf: str, mat_h_m: float | None) -> dict:
        shade = "baja"
        if "shade" in uses:
            shade = "alta"
        elif form == "Tree" and mat_h_m is not None:
            shade = "alta" if mat_h_m >= 15 else ("media" if mat_h_m >= 8 else "baja")

        food = None
        if "edible-fruit" in uses:
            food = "Fruto comestible"
        elif "food" in uses:
            food = "Alimento"

        foliage = LEAF_ES.get(leaf)

        pollinators = [POLLINATORS_ES.get(x, x) for x in split_values(row.get("Polinator"))]
        dispersal = [DISPERSAL_ES.get(x, x) for x in split_values(row.get("Dispersion"))]

        tags: list[str] = []
        if food == "Fruto comestible":
            tags.append("Frutal")
        elif food:
            tags.append("Alimenticia")
        if shade == "alta":
            tags.append("Sombra alta")
        elif shade == "media":
            tags.append("Sombra media")
        if foliage:
            tags.append(foliage)
        if origin == "Native":
            tags.append("Nativa")
        elif origin == "Exotic":
            tags.append("Exótica")
        if "medicinal" in uses:
            tags.append("Medicinal")
        if "ornamental" in uses:
            tags.append("Ornamental")
        if "timber" in uses:
            tags.append("Maderable")
        if "dye" in uses:
            tags.append("Tinte")
        if "invasive" in uses:
            tags.append("Invasora")

        char = row.get("Charismatic")
        return {
            "food": food,
            "shade": shade,
            "foliage": foliage,
            "native": origin == "Native",
            "medicinal": "medicinal" in uses,
            "ornamental": "ornamental" in uses,
            "timber": "timber" in uses,
            "dye": "dye" in uses,
            "invasive": "invasive" in uses,
            "pollinators": pollinators,
            "dispersal": dispersal,
            "charismatic": bool(char == 1 or char is True),
            "longevity": None if pd.isna(row.get("Longevity_cat")) else str(row.get("Longevity_cat")),
            "tags": tags,
        }

    species = []
    for _, row in sp_df.iterrows():
        name = row["Species_name"]
        mat_h = row.get("MatHeight_cm")
        mat_h_m = None if pd.isna(mat_h) else round(float(mat_h) / 100.0, 1)
        origin = str(row.get("Origin") or "")
        form = str(row.get("Form") or "")
        leaf = str(row.get("Leaf") or "")
        uses = split_values(row.get("Usos"))
        species.append({
            "name": name,
            "slug": slugify(name),
            "model": slugify(name),
            "common": common_by_sp.get(name),
            "family": family_by_sp.get(name, ""),
            "genus": genus_by_sp.get(name, ""),
            "abundance": int(row.get("Abundance") or 0),
            "origin": origin,
            "form": form,
            "leaf": leaf,
            "growth": str(row.get("GrowthRate") or ""),
            "matHeightM": mat_h_m,
            "uses": uses,
            "uicn": None if pd.isna(row.get("UICN_short")) else str(row.get("UICN_short")),
            "services": derive_services(row, uses, form, origin, leaf, mat_h_m),
        })
    species.sort(key=lambda s: (-s["abundance"], s["name"]))
    abundance_by_sp = {s["name"]: s["abundance"] for s in species}
    print(f"catálogo: {len(species)} especies, suma abundancias {sum(s['abundance'] for s in species)}")

    # GeoJSON
    feats = []
    form_counter = Counter()
    for i, row in indiv.iterrows():
        sp = clean_species_name(row["Species_name"])
        form = str(row.get("Form") or "")
        # use the trait table for form/origin, fallback to blanks
        tr = traits[traits["Species_name"].map(clean_species_name) == sp]
        if len(tr):
            form = str(tr.iloc[0].get("Form") or form)
            origin = str(tr.iloc[0].get("Origin") or "")
            mat_h = tr.iloc[0].get("MatHeight_cm")
        else:
            origin = ""
            mat_h = None
        form_counter[form] += 1
        est = row.get("ESTH")
        h = None
        if pd.notna(est) and float(est) > 0:
            h = round(float(est), 1)
        elif pd.notna(mat_h):
            h = round(float(mat_h) / 100.0, 1)
        dbh = row.get("AVGDBH")
        props = {
            "id": str(row["ID"]),
            "sp": sp,
            "cn": clean_common(sp, row.get("common_nam")),
            "family": family_by_sp.get(sp, ""),
            "form": form,
            "origin": origin,
            "h": h,
            "dbh": None if pd.isna(dbh) else round(float(dbh), 1),
            "trunk": None if pd.isna(row.get("TRUNK")) else int(row["TRUNK"]),
            "sector": str(row.get("Sector") or ""),
            "manzana": None if pd.isna(row.get("Manzana")) else str(row.get("Manzana")),
            "abundance": abundance_by_sp.get(sp, 0),
        }
        feats.append({
            "type": "Feature",
            "properties": props,
            "geometry": {"type": "Point", "coordinates": [round(float(row["X"]), 6), round(float(row["Y"]), 6)]},
        })

    def write_json(path: Path, obj):
        text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        path.write_text(text, encoding="utf-8")
        gz = len(gzip.compress(text.encode("utf-8"), 9))
        print(f"  {path.name:28s} {path.stat().st_size/1024:7.1f} KB raw  {gz/1024:6.1f} KB gz")

    write_json(OUT / "barrio_abajo_trees.geojson", {"type": "FeatureCollection", "features": feats})
    write_json(OUT / "species.json", {"species": species})

    stats = {
        "individuals": len(feats),
        "species": len(species),
        "genera": len({s["genus"] for s in species if s["genus"]}),
        "families": len({s["family"] for s in species if s["family"]}),
        "native": sum(1 for s in species if s["origin"] == "Native"),
        "exotic": sum(1 for s in species if s["origin"] == "Exotic"),
        "forms": dict(form_counter),
        "insidePerimeter": int(inside.sum()),
        "outsidePerimeter": int((~inside).sum()),
        "maxOutsideMeters": round(float(dist_out.max()), 2),
        "topSpecies": [{"name": s["name"], "common": s["common"], "count": s["abundance"], "form": s["form"]} for s in species[:12]],
    }
    (OUT / "stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    print("  stats:", {k: stats[k] for k in ["individuals", "species", "genera", "families", "forms", "outsidePerimeter"]})

    # Simple validation gates
    assert stats["individuals"] == 1256, stats["individuals"]
    assert sum(s["abundance"] for s in species) == 1256
    assert stats["species"] == 81
    assert all("geometry" in f and len(f["geometry"]["coordinates"]) == 2 for f in feats)


if __name__ == "__main__":
    main()
