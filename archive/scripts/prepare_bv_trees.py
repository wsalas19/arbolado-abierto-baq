"""ETL del censo arbóreo de Barranquilla Verde (Fases 1 y 2, 2026-10) -> capa estática.

Fuente cruda: data/raw/barranquilla_verde/ (descargada por scripts/fetch_bv_arbolado.py).
Salida intermedia en data/processed/bv_2026/ (normalización usada por el ETL unificado).
  barrio_abajo_trees.geojson   árboles BV dentro del polígono de Barrio Abajo
  species.json                 catálogo normalizado del subconjunto de Barrio Abajo
  species_total.json           tabla total de especies normalizadas de toda la ciudad
  stats.json                   resumen del subconjunto y de la ciudad
  meta.json                    procedencia, versiones de las fases y archivos

Run: uv run --with shapely --no-project python scripts/prepare_bv_trees.py
"""

from __future__ import annotations

import json
import math
import re
import statistics
import unicodedata
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

from shapely.geometry import Point, box, mapping, shape
import shapely
from shapely.ops import unary_union
from shapely.prepared import prep

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "barranquilla_verde"
OUT = ROOT / "data" / "processed" / "bv_2026"
CONTEXT = ROOT / "public" / "context"
BARRIO_GEOJSON = CONTEXT / "barrio_abajo.geojson"
EXISTING_SPECIES = ROOT / "data" / "processed" / "barrio_abajo_2023" / "species.json"
EXISTING_TREES = ROOT / "data" / "processed" / "barrio_abajo_2023" / "barrio_abajo_trees.geojson"
MASK_OUT = CONTEXT / "mask_fuera_cobertura.geojson"

LON0 = -74.7828
LAT0 = 10.9905
KX = 111320 * math.cos(math.radians(LAT0))
KY = 110540

# Erratas, autores y sinónimos presentes en el censo de Barranquilla Verde.
# Clave: nombre crudo en minúsculas (limpio). Valor: nombre científico canónico.
NAME_FIXES: dict[str, str] = {
    "crecentia cujete": "Crescentia cujete",
    "delonix refia": "Delonix regia",
    "sysgium malaccense": "Syzygium malaccense",
    "sysgium cumini": "Syzygium cumini",
    "pittecellobium dulce": "Pithecellobium dulce",
    "coccoloba ubifera": "Coccoloba uvifera",
    "phoenix canariencis": "Phoenix canariensis",
    "phoenix roebelenii": "Phoenix roebelenii",
    "nucifera cocos nucifera": "Cocos nucifera",
    "manguifera indica": "Mangifera indica",
    "handroantthus chrysotrichus": "Handroanthus chrysotrichus",
    "gliricia sepium": "Gliricidia sepium",
    "muntingia calabura": "Muntingia calabura",
    "spondia purpurea": "Spondias purpurea",
    "spondia mombin": "Spondias mombin",
    "wodyetia bifurcata": "Wodyetia bifurcata",
    "handroanthus coralibe": "Handroanthus coralibe",
    "handroantus coralibe": "Handroanthus coralibe",
    "ravenala madagascariensis ravenala madagascariensis": "Ravenala madagascariensis",
    "chrysobalanusicaco": "Chrysobalanus icaco",
    "cupressus lusitania": "Cupressus lusitanica",
    "dracaena fragans": "Dracaena fragrans",
    "elais guineensis": "Elaeis guineensis",
    "eucaliptus sp": "Eucalyptus sp.",
    "ochoroma pyramidale": "Ochroma pyramidale",
    "araucaria heterophylla catappa": "Araucaria heterophylla",
    "astronium graveolens jacq": "Astronium graveolens",
    "cordial alliodora": "Cordia alliodora",
    "erythina variegata": "Erythrina variegata",
    "erythroxilum coca": "Erythroxylum coca",
    "erythroxilum novogranatense": "Erythroxylum novogranatense",
    "ficus religioso": "Ficus religiosa",
    "guazama ulmifolia": "Guazuma ulmifolia",
    "guazuma ulmofolia": "Guazuma ulmifolia",
    "inga edullis": "Inga edulis",
    "somarouba glauca": "Simarouba glauca",
    "reutealis trisperma": "Reutealis trisperma",
    "caesalpinia ebano": "Caesalpinia ebano",
    "dalbergia retusa": "Dalbergia retusa",
    "hymenaea courbaril": "Hymenaea courbaril",
    "schinus molle": "Schinus molle",
    "donidia merrilli": "Adonidia merrillii",
    # Sinónimos / combinaciones para agrupar con el catálogo del censo 2023
    "quadrella odoratissima": "Morisonia odoratissima",
    "licania tomentosa": "Moquilea tomentosa",
    "prosopis juliflora": "Neltuma juliflora",
    "albizia saman": "Samanea saman",
    "samanea saman": "Samanea saman",
    "citrus aurantium": "Citrus x aurantium",
    "citrus aurantiifolia": "Citrus x aurantiifolia",
    "handroanthus serratifolia": "Handroanthus serratifolius",
    "chlorophora tinctoria": "Maclura tinctoria",
    "toxicodendrum striatum": "Toxicodendron striatum",
    "capparis baduca": "Capparis baducca",
}

# Nombres comunes en español (se prefieren sobre el catálogo 2023 si este trae
# etiquetas genéricas como "Plantas" o "dicots").
COMMON_NAMES: dict[str, str] = {
    "Mangifera indica": "Mango",
    "Hyophorbe lagenicaulis": "Palma botella",
    "Tabebuia rosea": "Apamate rosa",
    "Azadirachta indica": "Neem de la India",
    "Terminalia catappa": "Almendro malabar",
    "Guaiacum officinale": "Guayacán negro",
    "Morisonia odoratissima": "Naranjillo",
    "Gliricidia sepium": "Cacahuananche",
    "Calophyllum inophyllum": "Árbol de Santa María",
    "Wodyetia bifurcata": "Palma cola de zorro",
    "Ceiba pentandra": "Ceiba",
    "Melicoccus bijugatus": "Mamón",
    "Delonix regia": "Framboyán de Madagascar",
    "Terminalia buceras": "Olivo negro",
    "Cocos nucifera": "Cocotero",
    "Manilkara zapota": "Chicozapote",
    "Alstonia scholaris": "Alstonia",
    "Sabal mauritiiformis": "Palma de sombrero",
    "Spondias purpurea": "Ciruela de huesito",
    "Coccoloba acuminata": "Uvero de monte",
    "Moquilea tomentosa": "Oití",
    "Plumeria rubra": "Cacalosúchil",
    "Conocarpus erectus": "Mangle plateado",
    "Cordia sebestena": "Anacahuite",
    "Lonchocarpus violaceus": "Chicalá",
    "Cassia fistula": "Lluvia de oro",
    "Crescentia cujete": "Tecomate",
    "Sterculia apetala": "Castaño tropical",
    "Tecoma stans": "Sauco amarillo",
    "Moringa oleifera": "Moringa de la India",
    "Leucaena leucocephala": "Tepeguaje dormilón",
    "Syzygium malaccense": "Pomorro",
    "Albizia lebbeck": "Albizia",
    "Roystonea regia": "Palmera real",
    "Hura crepitans": "Jabilla",
    "Blighia sapida": "Huevo de gato",
    "Bulnesia arborea": "Guayacán amarillo",
    "Lagerstroemia speciosa": "Reina de las flores",
    "Pithecellobium dulce": "Guamúchil",
    "Ficus soatensis": "Ficus soatá",
    "Syzygium cumini": "Jambolán",
    "Ficus retusa": "Gomero",
    "Hibiscus elatus": "Majagua",
    "Eucalyptus tereticornis": "Eucalipto rojo",
    "Anacardium occidentale": "Marañón",
    "Tamarindus indica": "Tamarindo",
    "Handroanthus serratifolius": "Guayacán polvillo",
    "Coccoloba uvifera": "Uvero",
    "Senecio formosus": "Árnica morada",
    "Swinglea glutinosa": "Swinglea",
    "Toxicodendron striatum": "Manzanillo",
    "Bursera simaruba": "Almácigo",
    "Washingtonia robusta": "Palmera de abanico",
    "Bougainvillea spectabilis": "Veranera",
    "Araucaria heterophylla": "Araucaria",
    "Bismarckia nobilis": "Palma de Bismarck",
    "Phoenix canariensis": "Palmera canaria",
    "Guazuma ulmifolia": "Guásima",
    "Platymiscium pinnatum": "Granadillo",
    "Phoenix roebelenii": "Palmera de Roebelen",
    "Thespesia populnea": "Clemón",
    "Cordia dentata": "Uvito",
    "Samanea saman": "Samán",
    "Pachira quinata": "Ceiba colorada",
    "Elaeis guineensis": "Palma de aceite",
    "Senna siamea": "Casia de Siam",
    "Ficus benjamina": "Laurel de la India",
    "Handroanthus chrysanthus": "Roble amarillo",
    "Caryota mitis": "Palma cola de pescado",
    "Handroanthus chrysotrichus": "Lapacho amarillo",
    "Crateva tapia": "Naranjuelo",
    "Ficus elastica": "Caucho",
    "Annona muricata": "Guanábana",
    "Cascabela thevetia": "Venenillo",
    "Neltuma juliflora": "Trupillo",
    "Gmelina arborea": "Melina",
    "Cassia grandis": "Cañafístula",
    "Chrysobalanus icaco": "Icaco",
    "Ficus religiosa": "Árbol de Bodhi",
    "Spondias mombin": "Jobo",
    "Spathodea campanulata": "Tulipán africano",
    "Adonidia merrillii": "Palma de Manila",
    "Casuarina equisetifolia": "Casuarina",
    "Cordia alba": "Cordia blanca",
    "Morinda citrifolia": "Noni",
    "Averrhoa carambola": "Carambolo",
    "Artocarpus altilis": "Árbol del pan",
    "Citrus x aurantiifolia": "Limón criollo",
    "Psidium guajava": "Guayabo",
    "Caesalpinia mollis": "Caesalpinia",
    "Pseudobombax septenatum": "Ceibo barrigón",
    "Chrysophyllum cainito": "Caimito",
    "Jatropha integerrima": "Peregrina",
    "Ziziphus mauritiana": "Jinjol",
    "Enterolobium cyclocarpum": "Orejero",
    "Ficus benghalensis": "Baniano",
    "Citrus x aurantium": "Naranja agria",
    "Lantana camara": "Lantana",
    "Muntingia calabura": "Picaculo",
    "Persea americana": "Aguacate",
    "Vitex trifolia": "Vitex",
    "Astronium graveolens": "Goncalo alves",
    "Bunchosia armeniaca": "Frutilla",
    "Handroanthus coralibe": "Coralibe",
    "Ravenala madagascariensis": "Árbol del viajero",
    "Tabernaemontana litoralis": "Tabernaemontana",
    "Tectona grandis": "Teca",
    "Caesalpinia pluviosa": "Lapacho",
    "Clusia rosea": "Copey",
    "Cupressus lusitanica": "Ciprés",
    "Ficus carica": "Higuera",
    "Opuntia ficus-indica": "Tuna",
    "Annona squamosa": "Capulín",
    "Calophyllum brasiliense": "Palo María",
    "Calotropis gigantea": "Algodón de seda",
    "Capparis baducca": "Alcaparra",
    "Citrus reticulata": "Mandarina",
    "Dalbergia retusa": "Cocobolo",
    "Dracaena fragrans": "Tronco de Brasil",
    "Erythrina fusca": "Búcaro",
    "Eucalyptus sp.": "Eucalipto",
    "Kigelia africana": "Árbol de las salchichas",
    "Lagerstroemia indica": "Crespón",
    "Ochroma pyramidale": "Balsa",
    "Polyalthia longifolia": "Árbol de Asoka",
    "Pritchardia pacifica": "Palma de Fiji",
    "Schinus molle": "Molle",
    "Simarouba amara": "Marupá",
    "Albizia guachapele": "Guachapele",
    "Anacardium excelsum": "Espavel",
    "Annona cherimola": "Chirimoya",
    "Byrsonima crassifolia": "Nance",
    "Caesalpinia ebano": "Ébano",
    "Cecropia peltata": "Guarumo",
    "Cedrela odorata": "Cedro",
    "Maclura tinctoria": "Mora",
    "Cordia alliodora": "Laurel",
    "Cycas revoluta": "Cica",
    "Dypsis lutescens": "Palma areca",
    "Erythrina variegata": "Erythrina",
    "Erythroxylum coca": "Coca",
    "Erythroxylum novogranatense": "Coca colombiana",
    "Ficus microcarpa": "Ficus de la India",
    "Allamanda cathartica": "Copa de oro",
    "Bixa orellana": "Achiote",
    "Bougainvillea glabra": "Bugambilia",
    "Bursera graveolens": "Aceitilla",
    "Bursera tomentosa": "Copal",
    "Carica papaya": "Papaya",
    "Citrus x latifolia": "Limonero",
    "Citrus x limon": "Limonero",
    "Cnidoscolus aconitifolius": "Mala mujer",
    "Copernicia tectorum": "Palma de cera",
    "Elaeis oleifera": "Palma oleífera",
    "Eucalyptus globulus": "Eucalipto",
    "Ficus aurea": "Higuerón",
    "Hibiscus x archeri": "Hibisco",
    "Jatropha gossypiifolia": "Tua-tua",
    "Jatropha multifida": "Planta de coral",
    "Leucophyllum frutescens": "Cenizo",
    "Platycladus orientalis": "Árbol de la vida",
    "Plectrocarpa arborea": "Guayacán de bola",
    "Plumeria alba": "Alhelí blanco",
    "Plumeria obtusa": "Frangipani blanco",
    "Pseuderanthemum carruthersii": "Pseuderantemo",
    "Roystonea oleracea": "Palmera real",
    "Gardenia jasminoides": "Gardenia asiática",
    "Hymenaea courbaril": "Algarrobo",
    "Inga edulis": "Guamo",
    "Jasminum sambac": "Jazmín",
    "Miconia minutiflora": "Miconia",
    "Nerium oleander": "Adelfa",
    "Pouteria sapota": "Sapote",
    "Psidium araca": "Arazá",
    "Rhizophora mangle": "Mangle rojo",
    "Schefflera actinophylla": "Cheflera",
    "Simarouba glauca": "Aceituno",
    "Swietenia macrophylla": "Caoba",
    "Tapirira guianensis": "Tapirira",
    "Reutealis trisperma": "Árbol de sebo",
    "Sin identificar": "Sin identificar",
}

SHRUBS = {
    "Bougainvillea spectabilis",
    "Calotropis gigantea",
    "Cascabela thevetia",
    "Cycas revoluta",
    "Jatropha integerrima",
    "Lantana camara",
    "Miconia minutiflora",
    "Nerium oleander",
    "Opuntia ficus-indica",
    "Senecio formosus",
    "Tabernaemontana litoralis",
    "Vitex trifolia",
}

# Especies con altura madura > 20 m que el censo 2023 marcaba como nativas/exóticas
# se resuelven con el catálogo existente; para las nuevas se deja "Unknown".


def slugify(name: str) -> str:
    s = unicodedata.normalize("NFD", name).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_")


def clean_raw(s: str) -> str:
    s = " ".join(str(s or "").strip().split())
    return s.strip(" ,.;()[]")


def canonical_species(raw_name: str) -> tuple[str, str | None]:
    """Return (canonical name, key used for lookup)."""
    clean = clean_raw(raw_name)
    if not clean:
        return "Sin identificar", None
    key = clean.lower()
    if key in NAME_FIXES:
        canon = NAME_FIXES[key]
        return canon, canon
    # fallback: remove trailing author tokens after a valid binomial
    parts = clean.split()
    if len(parts) > 2:
        # keep Genus species (or Genus x species)
        if len(parts) >= 3 and parts[1].lower() in ("x", "×"):
            clean = " ".join(parts[:3])
        else:
            clean = " ".join(parts[:2])
    parts = clean.split()
    if len(parts) == 2:
        clean = f"{parts[0].capitalize()} {parts[1].lower()}"
    if clean.lower() in NAME_FIXES:
        canon = NAME_FIXES[clean.lower()]
        return canon, canon
    return clean, clean


def title_family(raw: str | None) -> str | None:
    raw = (raw or "").strip()
    if not raw:
        return None
    return raw.title() if raw.isupper() else raw[:1].upper() + raw[1:].lower()


def load_existing_catalog():
    data = json.loads(EXISTING_SPECIES.read_text(encoding="utf-8"))
    return {s["name"]: s for s in data.get("species", [])}


def pick_common(canon: str, existing: dict | None) -> str:
    if canon in COMMON_NAMES:
        return COMMON_NAMES[canon]
    common = (existing or {}).get("common")
    if common and common.strip() and common not in {"Plantas", "dicots"}:
        return common.strip()
    return canon


def pick_form(canon: str, family: str | None, existing: dict | None) -> str:
    if existing and existing.get("form"):
        return existing["form"]
    if family == "Arecaceae":
        return "Palm"
    if canon in SHRUBS:
        return "Shrub"
    if family == "Asteraceae":
        return "Grass"
    return "Tree"


def normalize_records(capas: list[dict]):
    city = []
    inside = []
    phase_info = []
    barrio_geom = shape(json.loads(BARRIO_GEOJSON.read_text(encoding="utf-8"))["features"][0]["geometry"])
    barrio_prepared = prep(barrio_geom)

    for capa in capas:
        fase = int(capa["fase"])
        version = capa["version"]
        rows = json.loads((RAW / f"fase{fase}_arboles_v{version}.json").read_text(encoding="utf-8"))
        puntos = json.loads((RAW / f"fase{fase}_puntos_v{version}.json").read_text(encoding="utf-8"))
        if len(rows) != int(capa["total"]):
            raise ValueError(f"Fase {fase}: {len(rows)} fichas vs total {capa['total']}")
        inside_n = 0
        for row in rows:
            n = int(row["n"])
            lon, lat = float(row["longitud"]), float(row["latitud"])
            if not (abs(lon - float(puntos["lon"][n])) < 2e-6 and abs(lat - float(puntos["lat"][n])) < 2e-6):
                raise ValueError(f"Fase {fase} n={n}: coordenada no coincide con puntos")
            is_inside = bool(barrio_prepared.contains(Point(lon, lat)))
            if is_inside:
                inside_n += 1
            rec = {
                "fase": fase,
                "n": n,
                "version": version,
                "fecha": row.get("fecha_actualizacion") or capa.get("fecha_actualizacion"),
                "localidad": row.get("localidad"),
                "barrio": row.get("barrio"),
                "emplazamiento": row.get("emplazamiento"),
                "codigo": row.get("codigo"),
                "familia_raw": row.get("familia"),
                "genero_raw": row.get("genero"),
                "especie_raw": row.get("especie"),
                "nombre_raw": row.get("nombre_cientifico"),
                "lat": lat,
                "lon": lon,
                "altura": row.get("altura_total"),
                "estado": row.get("estado"),
                "riesgo": row.get("riesgo"),
                "concepto": row.get("concepto_tecnico") or [],
                "insideBarrio": is_inside,
            }
            city.append(rec)
            if is_inside:
                inside.append(rec)
        phase_info.append({
            "fase": fase,
            "version": version,
            "fecha": capa.get("fecha_actualizacion"),
            "total": int(capa["total"]),
            "enBarrioAbajo": inside_n,
            "localidades": capa.get("localidades", []),
        })
    return city, inside, phase_info


def enrich(city: list[dict], existing_by_name: dict):
    for rec in city:
        canon, _ = canonical_species(rec["nombre_raw"])
        rec["sp"] = canon
        ex = existing_by_name.get(canon)
        rec["existing"] = ex
        rec["cn"] = pick_common(canon, ex)
        rec["family"] = title_family(rec["familia_raw"]) or (ex or {}).get("family")
        rec["genus"] = (ex or {}).get("genus") or (canon.split()[0] if canon != "Sin identificar" else None)
        rec["form"] = pick_form(canon, rec["family"], ex) if canon != "Sin identificar" else "Tree"
    # resolve canonical without explicit common mapping
    missing_common = sorted({r["sp"] for r in city if r["sp"] not in COMMON_NAMES})
    missing_common = [n for n in missing_common if not ((existing_by_name.get(n) or {}).get("common") or "").strip()]
    return missing_common


def risk_level(v: str | None) -> str:
    if not v:
        return "sin_dato"
    low = v.lower()
    if "severo" in low or low.startswith("sev"):
        return "severo"
    if low.startswith("md") or "moderado" in low:
        return "moderado"
    if "ninguno" in low or low.startswith("ng"):
        return "ninguno"
    return v


def summarize(records: list[dict], species_counts: Counter) -> dict:
    heights = [r["altura"] for r in records if isinstance(r["altura"], (int, float))]
    coords = Counter((round(r["lat"], 6), round(r["lon"], 6)) for r in records)
    return {
        "individuos": len(records),
        "especies": len([s for s in species_counts if s != "Sin identificar"]),
        "sinIdentificar": int(species_counts.get("Sin identificar", 0)),
        "generos": len({r["genus"] for r in records if r["genus"]}),
        "familias": len({r["family"] for r in records if r["family"]}),
        "localidades": dict(Counter(r["localidad"] for r in records)),
        "barrios": dict(Counter(r["barrio"] for r in records).most_common()),
        "formas": dict(Counter(r["form"] for r in records)),
        "estado": dict(Counter(r["estado"] or "Sin dato" for r in records)),
        "riesgo": dict(Counter(risk_level(r["riesgo"]) for r in records)),
        "emplazamiento": dict(Counter(r["emplazamiento"] or "Sin dato" for r in records)),
        "altura": {
            "min": min(heights) if heights else None,
            "max": max(heights) if heights else None,
            "mediana": statistics.median(heights) if heights else None,
        },
        "coordenadasDuplicadas": {
            "grupos": sum(1 for v in coords.values() if v > 1),
            "arboles": sum(v for v in coords.values() if v > 1),
            "maxGrupo": max(coords.values()) if coords else 0,
        },
        "fases": dict(Counter(r["fase"] for r in records)),
    }


def species_entry(canon: str, count: int, existing_by_name: dict, extra: dict) -> dict:
    existing = existing_by_name.get(canon)
    if existing:
        entry = {k: existing.get(k) for k in ("leaf", "growth", "matHeightM", "uses", "uicn", "services", "origin")}
    else:
        entry = {
            "leaf": None,
            "growth": None,
            "matHeightM": None,
            "uses": [],
            "uicn": None,
            "services": None,
            "origin": "Unknown",
        }
    if canon == "Sin identificar":
        family = None
        genus = None
        form = "Tree"
        common = "Sin identificar"
    else:
        family = (existing or {}).get("family")
        genus = (existing or {}).get("genus") or canon.split()[0]
        form = (existing or {}).get("form")
        common = pick_common(canon, existing)
    return {
        "name": canon,
        "slug": slugify(canon),
        "model": slugify(canon),
        "common": common,
        "family": family,
        "genus": genus,
        "abundance": count,
        **extra,
        "origin": entry["origin"],
        "form": form,
        "leaf": entry["leaf"],
        "growth": entry["growth"],
        "matHeightM": entry["matHeightM"],
        "uses": entry["uses"],
        "uicn": entry["uicn"],
        "services": entry["services"],
        "source": "Barranquilla Verde 2026",
    }


def build_species_table(records: list[dict], field: str, existing_by_name: dict, secondary_field: str, secondary_counter: Counter, secondary_label: str):
    counts = Counter(r["sp"] for r in records)
    # fill family/genus/form from records when the existing catalogue lacks the species
    derived = {}
    for r in records:
        d = derived.setdefault(r["sp"], {"family": None, "form": r["form"]})
        if d["family"] is None and r["family"]:
            d["family"] = r["family"]
    entries = []
    for canon, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        e = species_entry(canon, count, existing_by_name, {secondary_field: int(secondary_counter.get(canon, 0))})
        if not e["family"]:
            e["family"] = derived.get(canon, {}).get("family")
        if not e["form"] and canon != "Sin identificar":
            e["form"] = derived.get(canon, {}).get("form") or "Tree"
        if not e["genus"] and canon != "Sin identificar":
            e["genus"] = canon.split()[0]
        entries.append(e)
    return entries


def to_m(lon: float, lat: float) -> tuple[float, float]:
    return ((lon - LON0) * KX, (lat - LAT0) * KY)


def to_wgs(x: float, y: float) -> tuple[float, float]:
    return (x / KX + LON0, y / KY + LAT0)


def geom_to_wgs(g):
    def fn(xs, ys, z=None):
        return ([x / KX + LON0 for x in xs], [y / KY + LAT0 for y in ys])
    return shapely.ops.transform(fn, g)


def coverage_enclosure(points_m: list[tuple[float, float]]):
    """Grid occupancy enclosure (300 m cells + 150 m round buffer), dropping isolated components."""
    cell = 400.0
    grid = defaultdict(list)
    for i, (x, y) in enumerate(points_m):
        grid[(int(math.floor(x / cell)), int(math.floor(y / cell)))].append(i)

    parent = list(range(len(points_m)))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for (cx, cy), ids in grid.items():
        for dx, dy in ((1, 0), (0, 1), (1, 1), (1, -1)):
            other = grid.get((cx + dx, cy + dy))
            if not other:
                continue
            for i in ids:
                xi, yi = points_m[i]
                for j in other:
                    xj, yj = points_m[j]
                    if (xi - xj) ** 2 + (yi - yj) ** 2 <= cell * cell:
                        union(i, j)

    comp_size = Counter(find(i) for i in range(len(points_m)))
    kept = [i for i in range(len(points_m)) if comp_size[find(i)] >= 5]

    cover_cell = 300.0
    cells = {(int(math.floor(points_m[i][0] / cover_cell)), int(math.floor(points_m[i][1] / cover_cell))) for i in kept}
    boxes = [box(cx * cover_cell, cy * cover_cell, (cx + 1) * cover_cell, (cy + 1) * cover_cell) for cx, cy in cells]
    enclosure = unary_union(boxes).buffer(150, join_style="round", quad_segs=5).simplify(20, preserve_topology=True)
    return enclosure, len(points_m) - len(kept)


def write_gradient_mask(enclosure_m, out_path: Path):
    """Concentric gray bands outside the enclosure, fading from the edge outward."""
    world_m = box(*to_m(-75.8, 10.0), *to_m(-73.8, 12.0))
    edges = [0, 25, 55, 95, 145, 210, 290, 390, 520, 700, 950]
    opacities = [0.06, 0.11, 0.17, 0.24, 0.31, 0.38, 0.44, 0.49, 0.52, 0.55]
    feats = []
    prev = enclosure_m
    for i, op in enumerate(opacities):
        outer = enclosure_m.buffer(edges[i + 1], quad_segs=6)
        band = outer.difference(prev).simplify(5.0, preserve_topology=True)
        feats.append({
            "type": "Feature",
            "properties": {"capa": "fuera_cobertura", "op": op, "banda": i + 1},
            "geometry": round_coords(mapping(geom_to_wgs(band)), 6),
        })
        prev = outer
    beyond = world_m.difference(prev).simplify(10.0, preserve_topology=True)
    feats.append({
        "type": "Feature",
        "properties": {"capa": "fuera_cobertura", "op": 0.55, "banda": len(opacities) + 1},
        "geometry": round_coords(mapping(geom_to_wgs(beyond)), 6),
    })
    out_path.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return sum(shapely.get_num_coordinates(shape(f["geometry"])) for f in feats)


def round_coords(obj, nd=6):
    if isinstance(obj, float):
        return round(obj, nd)
    if isinstance(obj, (list, tuple)):
        return [round_coords(v, nd) for v in obj]
    return obj


def write_city_compact(records: list[dict], target: Path):
    outside = [r for r in records if not r["insideBarrio"]]
    def dic(vals):
        uniq = []
        idx = {}
        for v in vals:
            if v not in idx:
                idx[v] = len(uniq)
                uniq.append(v)
        return uniq, [idx[v] for v in vals]

    sp_dict, sp_arr = dic([r["sp"] for r in outside])
    estado_dict, estado_arr = dic([r["estado"] or "" for r in outside])
    riesgo_dict, riesgo_arr = dic([risk_level(r["riesgo"]) for r in outside])
    empl_dict, empl_arr = dic([r["emplazamiento"] or "" for r in outside])
    barrio_dict, barrio_arr = dic([r["barrio"] or "" for r in outside])
    payload = {
        "count": len(outside),
        "fecha": "2026-10",
        "dict": {
            "sp": sp_dict,
            "estado": estado_dict,
            "riesgo": riesgo_dict,
            "empl": empl_dict,
            "barrio": barrio_dict,
        },
        "lat": [round(r["lat"], 6) for r in outside],
        "lon": [round(r["lon"], 6) for r in outside],
        "sp": sp_arr,
        "h": [r["altura"] for r in outside],
        "estado": estado_arr,
        "riesgo": riesgo_arr,
        "empl": empl_arr,
        "barrio": barrio_arr,
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    target.write_text(text, encoding="utf-8")
    return len(outside), len(text)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    capas = json.loads((RAW / "capas.json").read_text(encoding="utf-8"))
    city, inside, phase_info = normalize_records(capas)
    existing_by_name = load_existing_catalog()
    missing_common = enrich(city, existing_by_name)
    if missing_common:
        raise SystemExit(f"Faltan nombres comunes para: {missing_common}")

    city_counts = Counter(r["sp"] for r in city)
    inside_counts = Counter(r["sp"] for r in inside)
    baq_abundance = Counter(r["sp"] for r in inside)

    # GeoJSON subset inside Barrio Abajo, schema aligned with public/trees/barrio_abajo_trees.geojson
    features = []
    for r in sorted(inside, key=lambda r: (r["fase"], r["n"])):
        features.append({
            "type": "Feature",
            "properties": {
                "id": f"BV-{r['fase']}-{r['n']:05d}",
                "sp": r["sp"],
                "cn": r["cn"],
                "family": r["family"],
                "form": r["form"],
                "origin": (r["existing"] or {}).get("origin", "Unknown"),
                "h": r["altura"],
                "dbh": None,
                "trunk": None,
                "sector": None,
                "manzana": None,
                "abundance": int(baq_abundance[r["sp"]]),
                "estado": r["estado"],
                "riesgo": risk_level(r["riesgo"]),
                "riesgoTexto": r["riesgo"],
                "emplazamiento": r["emplazamiento"],
                "concepto": r["concepto"],
                "fase": r["fase"],
                "n": r["n"],
                "barrio": r["barrio"],
                "codigo": r["codigo"],
                "fecha": r["fecha"],
            },
            "geometry": {"type": "Point", "coordinates": [round(r["lon"], 6), round(r["lat"], 6)]},
        })

    species_baq = build_species_table(inside, "abundance", existing_by_name, "abundanceTotal", city_counts, "total ciudad")
    species_total = build_species_table(city, "abundance", existing_by_name, "abundanceBarrioAbajo", inside_counts, "Barrio Abajo")

    stats = {
        "fuente": "Barranquilla Verde - Observatorio Ambiental",
        "fechaDatos": "2026-10",
        "barrioAbajo": summarize(inside, inside_counts),
        "ciudad": summarize(city, city_counts),
        "topSpeciesBarrioAbajo": [
            {"name": s["name"], "common": s["common"], "count": s["abundance"], "form": s["form"]}
            for s in species_baq[:12]
        ],
    }
    meta = {
        "nombre": "Censo arbóreo de Barranquilla Verde (Fases 1 y 2)",
        "fuente": "EPA Barranquilla Verde - Observatorio Ambiental",
        "url": "https://observatorio.barranquillaverde.gov.co/maps",
        "api": "https://observatorio.barranquillaverde.gov.co/api",
        "fechaDatos": "2026-10",
        "generado": date.today().isoformat(),
        "alcancePublicado": "Árboles dentro del polígono de Barrio Abajo (subconjunto de Fase 1)",
        "fases": phase_info,
        "conteos": {
            "ciudad": len(city),
            "barrioAbajo": len(inside),
            "especiesCiudad": len([s for s in species_total if s["name"] != "Sin identificar"]),
            "especiesBarrioAbajo": len(species_baq),
        },
        "archivos": {
            "trees": "barrio_abajo_trees.geojson",
            "species": "species.json",
            "speciesTotal": "species_total.json",
            "stats": "stats.json",
        },
        "nota": "Insumo intermedio de normalización; el registro público unificado se genera con scripts/prepare_arbolado_abierto.py.",
    }

    def write(name: str, obj):
        text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        (OUT / name).write_text(text, encoding="utf-8")
        print(f"  {name:28s} {len(text) / 1024:8.1f} KB")

    print(f"Barrio Abajo: {len(inside)} árboles; ciudad: {len(city)} árboles")
    print(f"Especies BAQ: {len(species_baq)}; especies ciudad (sin 'Sin identificar'): {len([s for s in species_total if s['name'] != 'Sin identificar'])}")
    write("barrio_abajo_trees.geojson", {"type": "FeatureCollection", "features": features})
    write("species.json", {"species": species_baq})
    write("species_total.json", {"species": species_total})
    write("stats.json", stats)
    write("meta.json", meta)

    n_outside, compact_bytes = write_city_compact(city, OUT / "ciudad_trees.json")
    print(f"  {'ciudad_trees.json':28s} {compact_bytes / 1024:8.1f} KB ({n_outside} árboles fuera de Barrio Abajo)")

    # Enclosure polygon from the full tree cloud (BV + censo 2023), excluding isolated outliers
    existing_baq = json.loads(EXISTING_TREES.read_text(encoding="utf-8"))["features"]
    all_points = [to_m(r["lon"], r["lat"]) for r in city] + [
        to_m(f["geometry"]["coordinates"][0], f["geometry"]["coordinates"][1]) for f in existing_baq
    ]
    enclosure_m, dropped = coverage_enclosure(all_points)
    mask_nodes = write_gradient_mask(enclosure_m, MASK_OUT)
    enclosure_wgs = geom_to_wgs(enclosure_m)
    enclave_area_ha = round(enclosure_m.area / 10000, 1)
    print(f"  cobertura: {enclave_area_ha} ha, {dropped} puntos atípicos excluidos; máscara {MASK_OUT.name} ({mask_nodes} nodos)")
    meta["cobertura"] = {
        "areaHa": enclave_area_ha,
        "puntosAtipicosExcluidos": dropped,
        "partes": len(enclosure_m.geoms) if enclosure_m.geom_type == "MultiPolygon" else 1,
        "archivoMascara": "context/mask_fuera_cobertura.geojson",
        "arbolesFueraDeBarrioAbajo": n_outside,
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # validation gates
    assert len(features) == len(inside)
    assert sum(s["abundance"] for s in species_baq) == len(inside)
    assert sum(s["abundance"] for s in species_total) == len(city)
    assert all(s["common"] for s in species_baq) and all(s["common"] for s in species_total)
    assert all(f["properties"]["sp"] and f["properties"]["cn"] for f in features)
    compact = json.loads((OUT / "ciudad_trees.json").read_text(encoding="utf-8"))
    assert compact["count"] == n_outside == len(city) - len(inside)
    assert len(compact["lat"]) == len(compact["lon"]) == len(compact["sp"]) == n_outside
    assert MASK_OUT.exists() and json.loads(MASK_OUT.read_text(encoding="utf-8"))["features"]
    print("OK validaciones")


if __name__ == "__main__":
    main()
