# Servicios ecosistémicos por especie — Barrio Abajo (piloto)

Investigación derivada del censo de árboles de Barrio Abajo (2023, 1.256 individuos, 81 especies). El catálogo unificado actual tiene 180 especies identificadas; los rasgos y servicios de esta hoja se conservan para las 81 especies del censo 2023
y de la hoja de rasgos `CaracteristicasEspecies` de Data S1
(`genbiodiv/BarrioAbajoTrees_v4`), complementada con referencias externas para las especies dominantes.

## Cómo se clasificó cada servicio

| Campo | Regla usada |
| :--- | :--- |
| **Frutal / alimenticia** | `Usos` del censo contiene `edible-fruit` → *Frutal*; contiene `food` → *Alimenticia*. |
| **Sombra** | Estimación indicativa por porte: `Usos` contiene `shade` → alta; árbol con altura madura ≥ 15 m → alta; 8–15 m → media; < 8 m o palma/arbusto/herbácea → baja. |
| **Follaje** | `Leaf`: `evergreen` → perenne; `semideciduous` → semicaducifolio; `deciduous` → caducifolio. |
| **Origen** | `Origin`: nativa / exótica / sin dato. |
| **Polinización** | `Polinator`: murciélagos, insectos y abejas, aves, viento. |
| **Dispersión** | `Dispersion`: fauna (aves y mamíferos), viento, agua, explosión del fruto. |
| **Otros usos** | `Usos`: medicinal, ornamental, maderable (`timber`), tinte (`dye`), invasora (`invasive`). |
| **Categoría UICN** | `UICN_short` de la hoja de especies. |

> **Límite:** la sombra es una clasificación indicativa de porte/forma, no una medición de dosel;
> la presencia de flores o frutos en Barrio Abajo puede variar por estación y manejo. Es una lectura
> ecológica del censo, no una evaluación formal de servicios ecosistémicos. `species.json` guarda
> los campos estructurados en `services` y las etiquetas cortas en `services.tags`.

## Panorama del censo (por especies e individuos)

| Servicio / atributo | Especies | Individuos | Lectura |
| :--- | --: | --: | :--- |
| Frutal (fruto comestible) | 19 | 404 | 32 % del arbolado censado es frutal; dominan Mango y Almendro malabar |
| Alimenticia (otro uso alimentario) | 3 | 19 | Cnidoscolus, Copernicia, Coccoloba |
| Sombra alta | 29 | 805 | 64 % de los individuos aportan sombra alta estimada |
| Sombra media | 13 | 105 | |
| Perenne (siempreverde) | 55 | 791 | 63 % de los individuos conservan follaje todo el año |
| Caducifolio | 20 | 412 | pierden hoja en época seca (sombra estacional) |
| Semicaducifolio | 5 | 52 | |
| Nativa | 37 | 474 | 38 % de los individuos; 46 % de las especies |
| Exótica | 42 | 780 | 62 % de los individuos; 52 % de las especies |
| Medicinal | 19 | 157 | |
| Ornamental | 39 | 602 | |
| Maderable | 3 | 5 | |
| Tinte | 1 | 1 | Bixa orellana |
| Invasora | 1 | 8 | Leucaena leucocephala (alerta de manejo) |

Polinizadores (individuos): insectos y abejas **1.041**, murciélagos **193** (casi todas palmas),
viento **12**, aves **6**. Dispersión (individuos): fauna **887**, viento **275**, agua **24**,
explosión **5**.

## Las 12 especies dominantes (75,2 % de los individuos)

| Especie | Común | Ind. | Servicios clave en la ciudad | Notas de investigación |
| :--- | :--- | --: | :--- | :--- |
| *Mangifera indica* | Mango | 207 | **Frutal**, sombra alta, perenne, exótica | Copa densa; fruto para personas y fauna; polinización por insectos; dispersión por fauna. Categoría UICN global DD. |
| *Tabebuia rosea* | Apamate rosa | 174 | Sombra alta, **caducifolio**, **nativa**, ornamental | Árbol nativo muy ornamental; flores rosadas en época seca; atrae insectos polinizadores; semillas aladas dispersadas por viento. |
| *Adonidia merrillii* | Palma de Manila | 120 | Perenne, ornamental, exótica | Palma pequeña; polinizada por murciélagos y dispersada por fauna; **VU** en su hábitat natural (cultivada ampliamente). Aporta poca sombra. |
| *Terminalia catappa* | Almendro malabar | 110 | **Frutal**, sombra alta (estacional), caducifolio, exótica | Copa en pisos; semilla comestible tipo almendra; tolera salinidad y suelos arenosos costeros (útil en el litoral); frutos dispersados por fauna; ornamental/avenida. |
| *Azadirachta indica* | Neem de la India | 83 | **Sombra** alta, perenne, exótica | Copa densa; resistente a sequía; usos medicinales (neem); polinización por insectos; dispersión por fauna. |
| *Plumeria obtusa* | Frangipani blanco | 52 | Perenne, ornamental, exótica | Árbol pequeño de ramas carnosas y flores blancas fragantes; polinización por insectos; porte bajo → sombra limitada. |
| *Plectrocarpa arborea* | Guayacán de bola | 46 | Sombra alta, semicaducifolio, **nativa**, ornamental | Árbol nativo de bosque seco; flores amarillo-naranja; polinización por insectos y dispersión por fauna; crecimiento lento. |
| *Ficus benjamina* | Laurel de la India | 41 | Sombra alta, perenne, exótica, ornamental | Copa densa y colgante; higos que alimentan fauna; polinización especializada por avispas de higo (insectos); raíces agresivas: sembrar lejos de redes y andenes. |
| *Roystonea regia* | Palma real | 40 | Perenne, **nativa**, medicinal | Palma nativa de gran porte; flores polinizadas por murciélagos; frutos dispersados por fauna; sombra baja por copa plumosa. |
| *Guaiacum officinale* | Guayacán negro | 30 | Sombra media, perenne, **nativa**, medicinal | Árbol nativo pequeño de crecimiento lento; madera y resina medicinales; flores azules; **EN** (en peligro) según UICN. |
| *Ceiba pentandra* | Ceiba | 23 | Sombra alta (estacional), caducifolio, **nativa**, ornamental | Árbol emergente de gran porte con contrafuertes; polinización por murciélagos; semillas dispersadas por viento; símbolo paisajístico. |
| *Gliricidia sepium* | Cacahuananche | 19 | Sombra alta, caducifolio, **nativa**, medicinal | Leguminosa fijadora de nitrógeno y usada como cerca viva/abono verde (Winrock, FAO); flores rosadas atractivas para insectos; dispersión por fauna. |

La hoja de rasgos clasifica *Roystonea regia* como nativa y de uso medicinal; su porte alto no se
traduce en sombra densa.

### Especies con servicios o alertas destacadas

- **Frutales nativos:** *Melicoccus bijugatus* (mamón), *Manilkara zapota* (chicozapote),
  *Spondias mombin* (jobo), *Spondias purpurea* (ciruela de huesito), *Coccoloba uvifera* (uvero),
  *Annona muricata* (guanábana), *Annona squamosa* (anón).
- **Frutales exóticos:** *Mangifera indica*, *Terminalia catappa*, *Cocos nucifera*,
  *Carica papaya*, *Citrus* spp., *Tamarindus indica*, *Anacardium occidentale*, *Artocarpus altilis*.
- **Palmas y murciélagos:** casi la totalidad de las 193 palmas del censo dependen de murciélagos
  como polinizadores (*Adonidia*, *Roystonea*, *Cocos*, *Elaeis*, *Copernicia*), lo que las hace
  clave para la fauna urbana nocturna.
- **Sombra estacional:** *Tabebuia rosea*, *Terminalia catappa*, *Ceiba pentandra* y
  *Gliricidia sepium* son caducifolios: su sombra es fuerte en época de lluvias y se reduce en
  sequía; los perennes (Mango, Neem, Ficus, palmas) mantienen cobertura todo el año.
- **Alertas de manejo:** *Leucaena leucocephala* está listada como invasora en el censo (y en
  listados internacionales); *Hura crepitans* dispersa semillas por explosión del fruto (tóxica);
  *Guaiacum officinale* (EN) y *Adonidia merrillii* (VU) tienen categorías UICN de preocupación;
  *Ficus benjamina* requiere manejo por raíces y resina.
- **Servicios culturales:** 27 especies carismáticas en la hoja de rasgos; 39 especies ornamentales
  (602 individuos), con *Tabebuia rosea*, *Ceiba pentandra* y *Delonix regia* como principales
  atractivos paisajísticos.

## Referencias y fuentes

- Censo de Barrio Abajo 2023 y hoja de rasgos `CaracteristicasEspecies`: `genbiodiv/BarrioAbajoTrees_v4`
  (`data/Data_S1_Barrio_Abajo_tree_inventory.xlsx`).
- *Terminalia catappa*: World Flora Online; NParks Flora & Fauna Web; Heliyon (2025) revisión;
  GISD/IUCN (tolerancia costera, semillas comestibles, sombra); World Agroforestry (usos).
- *Gliricidia sepium*: Winrock International (2018), “the quintessential agroforestry species”;
  FAO Ecocrop; USDA Plant Guide (fijación de nitrógeno, cerca viva, sombra, abono verde).
- *Leucaena leucocephala*: GISD/IUCN; Frontiers in Agronomy (2022) sobre potencial invasor.
- *Mangifera indica*, *Tabebuia rosea*, *Azadirachta indica*, *Plumeria obtusa*, *Ficus benjamina*,
  *Ceiba pentandra*, *Guaiacum officinale*, *Plectrocarpa arborea*, *Roystonea regia*,
  *Adonidia merrillii*: World Flora Online / Kew POWO; Missouri Botanical Garden Plant Finder;
  NParks; catálogo de flora del Valle de Aburrá (EIA); ArbolesOrnamentales.es; IUCN Red List.
- Categorías UICN tomadas de `UICN_short` en el workbook; pueden estar desactualizadas respecto a
  la lista roja vigente.

## Uso en el catálogo

`public/censo/species.json` incluye por especie `services` (food, shade, foliage, native,
medicinal, ornamental, timber, dye, invasive, pollinators, dispersal, charismatic, longevity,
tags). El drawer **Catálogo de especies** muestra las etiquetas principales (frutal, sombra,
perenne/caducifolio, nativa/exótica, usos) y permite filtrar escribiendo, por ejemplo,
`frutal`, `sombra`, `nativa` o `medicinal`.
