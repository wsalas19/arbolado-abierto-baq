# Catálogo de árboles y modelos 3D — idea de trabajo

## Regla del mapa

| Zona | Fuente | Modelo 3D |
| :--- | :--- | :--- |
| **Barrio Abajo** (dentro del polígono) | Registro unificado (`public/censo/trees.json`, `public/censo/species.json`) | Modelo de la **especie** del punto: `sp` → `species.json` → `model` (slug) → `models/out/<slug>.glb` |
| **Resto de Barranquilla** (fuera del polígono) | Inventario ciudad 2017, 78.819 puntos sin especie (`green-bq/data/raw/arboles.geojson`) | **1 solo modelo genérico de copa redonda**: `models/out/generico_redondo.glb` |

Los puntos del censo están georreferenciados y visibles en el mapa (círculos por forma de vida).
Los modelos 3D se integran en la vista del mapa mediante una capa personalizada de MapLibre con
Three.js (`src/trees3d.ts`, toggle **“Árboles 3D”**): instanciación por especie (`InstancedMesh`
por slug, limitada a los árboles cercanos a la cámara) y `generico_redondo.glb` como respaldo.
Las **12 especies dominantes** (Lotes A, B y C) están completas y aprobadas (versión v3).

## Catálogo: 81 especies, 1.256 individuos

- Formas: 62 árboles (1.037 individuos), 10 palmas (193), 7 arbustos (23), 2 herbáceas (3).
- Las **12 especies dominantes concentran el 75,2 %** (945 individuos); las 20 primeras, el 84,3 %.
- Estrategia: modelo de referencia propio para las dominantes y plantillas paramétricas de Sculta
  (copa redonda, paraguas, columnar, palma, arbusto, herbácea) para las especies raras; se refinan
  por demanda. Cada archivo `.sculta` se llama igual que el `slug` de su especie.

## Prioridad 1 — especies dominantes (modelo a medida con referencia)

| # | Especie | Nombre común | Forma | Ind. | Altura ref. | Rasgos para el modelo | Referencia |
| :-: | :--- | :--- | :--- | --: | --: | :--- | :--- |
| 1 | *Mangifera indica* | Mango | Árbol | 207 | 19,8 m | Copa densa redondeada/domo, tronco grueso, hojas lanceoladas verde oscuro | [Wikipedia](https://en.wikipedia.org/wiki/Mangifera_indica) |
| 2 | *Tabebuia rosea* | Apamate rosa | Árbol | 174 | 25,3 m | Copa ovalada-redondeada, caducifolio, flores rosadas en trompeta cuando está sin hoja | [Wikipedia](https://en.wikipedia.org/wiki/Tabebuia_rosea) |
| 3 | *Adonidia merrillii* | Palma de Manila | Palma | 120 | 7,9 m | Tronco delgado anillado, capitel, frondas pinnadas arqueadas hacia fuera | [Wikipedia](https://en.wikipedia.org/wiki/Adonidia_merrillii) |
| 4 | *Terminalia catappa* | Almendro malabar | Árbol | 110 | 27,4 m | Copa en pisos horizontales (pagoda), hojas grandes obovadas en rosetas | [WFO](https://www.worldfloraonline.org/taxon/wfo-0000406800) · [NParks](https://www.nparks.gov.sg/florafaunaweb/flora/3/1/3181) |
| 5 | *Azadirachta indica* | Neem de la India | Árbol | 83 | 18,3 m | Copa redonda densa, siempreverde, follaje fino verde claro brillante | [Wikipedia](https://en.wikipedia.org/wiki/Azadirachta_indica) |
| 6 | *Plumeria obtusa* | Frangipani blanco | Árbol | 52 | 5,2 m | Tronco corto, ramas gruesas y suculentas divergentes, rosetas de hojas en las puntas, flores blancas | [Missouri BG](https://www.missouribotanicalgarden.org/PlantFinder/PlantFinderDetails.aspx?kempercode=f412) · [NTBG](https://ntbg.org/database/plants/detail/plumeria-obtusa) |
| 7 | *Plectrocarpa arborea* | Guayacán de bola | Árbol | 46 | 20,1 m | Copa globosa densa (7–14 m de ancho), hojas compuestas, flores amarillo-naranja | [EIA Valle de Aburrá](https://catalogofloravalleaburra.eia.edu.co/species/160) · [Arb. ornamentales](https://arbolesornamentales.es/Bulnesiaarborea.htm) |
| 8 | *Ficus benjamina* | Laurel de la India | Árbol | 41 | 16,2 m | Copa redondeada densa con ramillas colgantes/llorona, raíces aéreas | [Wikipedia](https://en.wikipedia.org/wiki/Ficus_benjamina) |
| 9 | *Roystonea regia* | Palma real | Palma | 40 | 29,9 m | Tronco alto gris anillado, capitel verde, frondas pinnadas arqueadas | [Wikipedia](https://en.wikipedia.org/wiki/Roystonea_regia) |
| 10 | *Guaiacum officinale* | Guayacán negro | Árbol | 30 | 10,1 m | Árbol pequeño de copa densa redondeada, crecimiento lento, flores azules | [Wikipedia](https://en.wikipedia.org/wiki/Guaiacum_officinale) |
| 11 | *Ceiba pentandra* | Ceiba | Árbol | 23 | 45,7 m | Tronco enorme con contrafuertes, copa emergente en paraguas/platos superpuestos | [Wikipedia](https://en.wikipedia.org/wiki/Ceiba_pentandra) |
| 12 | *Gliricidia sepium* | Cacahuananche | Árbol | 19 | 19,8 m | Copa abierta y aireada, ramas ascendentes, flores rosadas | [Wikipedia](https://en.wikipedia.org/wiki/Gliricidia_sepium) |

## Prioridad 2 — siguientes 8 (hasta 84,3 % acumulado)

| Especie | Común | Forma | Ind. | Rasgo principal |
| :--- | :--- | :--- | --: | :--- |
| *Cnidoscolus aconitifolius* | Malas mujeres | Árbol | 15 | Arbusto/árbolito de 2–4 m, hojas lobuladas |
| *Cocos nucifera* | Cocotero | Palma | 16 | Tronco curvado, corona de frondas largas |
| *Melicoccus bijugatus* | Mamón | Árbol | 13 | Copa densa redondeada, hojas compuestas |
| *Alstonia scholaris* | Alstonia | Árbol | 12 | Copa en pisos/piramidal, hojas en verticilos |
| *Cascabela thevetia* | Venenillo | Árbol | 12 | Arbusto/árbolito de copa estrecha, flores amarillas |
| *Manilkara zapota* | Chicozapote | Árbol | 12 | Copa redondeada densa, siempreverde |
| *Crescentia cujete* | Tecomate | Árbol | 11 | Copa abierta irregular, ramas extendidas |
| *Moringa oleifera* | Moringa de la India | Árbol | 9 | Copa abierta, follaje plumoso |

## Modelo genérico (fuera de Barrio Abajo)

- `models/generico_redondo.sculta` → `models/out/generico_redondo.glb` (24 KB, ~424 tris).
- Reutiliza la silueta de copa globosa del lote anterior; único modelo válido para la nube de
  78.819 árboles sin clasificar (2017) fuera del polígono de Barrio Abajo.
- El resto de siluetas del lote anterior (paraguas, columnar, abierta, xerófita, palma) quedan
  archivadas y no se usan para la nube sin clasificar.

## Pipeline de modelos

1. `models/species/<slug>.sculta` — escena multiparte (`tronco`, `copa`, `flor` opcional) con
   primitivas Sculta; escala en metros según altura del censo. Estado por modelo en
   `models/manifest.json` (`status`, `version`).
2. `npx -y sculta-3d eval --strict --scene --out models/out/<slug>.glb --render models/previews/<slug>.png`.
3. `species.json` ya incluye `slug`, `model` y `abundance`; el visor resuelve modelo por `sp` y
   cae al genérico por forma si el modelo específico aún no existe.
4. Vista previa 4 ángulos por especie para revisión antes de subirla al mapa.

## Licencia y procedencia de los datos del censo

El censo proviene de `genbiodiv/BarrioAbajoTrees_v4` (Data S1, 2023). Se cuenta con autorización
de uno de los investigadores que recolectó los datos; además, el mismo inventario está publicado
en iNaturalist, por lo que no hay brecha de licencia al publicarlo. `public/censo/` (registro unificado
derivado, `species.json` y `stats.json`) se versiona en el repo junto con la atribución al
estudio original.
