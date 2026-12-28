# Modelos 3D y servicios ecosistémicos

## Árboles 3D en el visor

Los árboles del censo se dibujan con una capa personalizada de MapLibre + Three.js
(`src/trees3d.ts`, toggle **“Árboles 3D”**): instanciación por especie (`InstancedMesh` por slug,
limitada a los árboles cercanos a la cámara) con `models/out/<slug>.glb`. Si la especie no tiene
modelo propio, se usa `generico_redondo.glb` (copa redonda genérica) y su preview en el catálogo.

Las **12 especies dominantes** tienen modelo propio hecho con **Sculta** y cubren el 61 % de los
árboles identificados del censo unificado:

| Especie | Común | Forma | Individuos |
| :--- | :--- | :--- | --: |
| *Mangifera indica* | Mango | Árbol | 11.665 |
| *Tabebuia rosea* | Apamate rosa | Árbol | 3.943 |
| *Azadirachta indica* | Neem de la India | Árbol | 2.499 |
| *Terminalia catappa* | Almendro malabar | Árbol | 2.235 |
| *Guaiacum officinale* | Guayacán negro | Árbol | 1.276 |
| *Gliricidia sepium* | Cacahuananche | Árbol | 757 |
| *Ceiba pentandra* | Ceiba | Árbol | 693 |
| *Roystonea regia* | Palmera real | Palma | 136 |
| *Adonidia merrillii* | Palma de Manila | Palma | 134 |
| *Ficus benjamina* | Laurel de la India | Árbol | 69 |
| *Plumeria obtusa* | Frangipani blanco | Árbol | 52 |
| *Plectrocarpa arborea* | Guayacán de bola | Árbol | 46 |

El catálogo lateral muestra la preview isométrica propia solo para estas 12 especies
(`MODELS_WITH_ISO_PREVIEW` en `src/main.ts`); el resto usa `public/previews/generico_redondo.png`.
El censo completo es de 38.519 árboles y 178 especies identificadas.

## Pipeline y cómo agregar un modelo

1. Crear la escena multiparte `models/species/<slug>.sculta` (`tronco`, `copa` y `flor` opcional),
   escalada en metros según la altura de referencia del censo.
2. Evaluar y renderizar:

```bash
pnpm dlx sculta-3d eval --strict --scene \
  --out models/out/<slug>.glb --render models/previews/<slug>.png
```

3. Copiar la preview a `public/previews/<slug>.png`, agregar el slug a
   `MODELS_WITH_ISO_PREVIEW` en `src/main.ts` y registrar estado/versión en
   `models/manifest.json`. `src/trees3d.ts` descubre los GLB de `models/out/*.glb` en build
   (Vite los emite como assets con hash); `public/censo/species.json` ya asigna `slug` y `model`.
4. Verificar con `pnpm verify` y en el visor que el modelo aparece y escala bien.

`models/manifest.json` (generado con Sculta 0.5.0) lista cada modelo con archivo, preview,
dimensiones, triángulos, materiales, estado y versión.

## Servicios ecosistémicos en el catálogo

Los rasgos por especie provienen de la hoja `CaracteristicasEspecies` de
`genbiodiv/BarrioAbajoTrees_v4` (censo 2023), complementada con referencias externas para las
especies dominantes (World Flora Online/Kew, Missouri Botanical Garden, NParks, IUCN, entre
otras). Reglas de clasificación:

| Campo | Regla usada |
| :--- | :--- |
| Frutal / alimenticia | `Usos` contiene `edible-fruit` → Frutal; contiene `food` → Alimenticia |
| Sombra | `Usos` con `shade` → alta; si no, altura madura ≥ 15 m → alta, 8–15 m → media, < 8 m o palma/arbusto/herbácea → baja |
| Follaje | `Leaf`: `evergreen` → perenne, `semideciduous` → semicaducifolio, `deciduous` → caducifolio |
| Origen | `Origin`: nativa, exótica o sin dato |
| Polinización | `Polinator`: insectos y abejas, murciélagos, aves, viento |
| Dispersión | `Dispersion`: fauna, viento, agua, explosión del fruto |
| Otros usos | `Usos`: medicinal, ornamental, maderable, tinte, invasora |
| Categoría UICN | `UICN_short` de la hoja de especies |

`public/censo/species.json` guarda los campos estructurados en `services` y las etiquetas cortas
en `services.tags` (p. ej. `Frutal`, `Sombra alta`, `Perenne`, `Nativa`, `Medicinal`,
`Ornamental`). El drawer **Catálogo de especies** las muestra y los chips de filtro del visor
(`servicios`, persistido en URL/`localStorage`) filtran puntos y árboles 3D por etiqueta.

> La sombra es una estimación indicativa por porte/forma, no una medición de dosel; la lectura
> ecológica del censo no reemplaza una evaluación formal de servicios ecosistémicos. Las
> categorías UICN pueden estar desactualizadas respecto a la lista roja vigente.

## Procedencia y atribución

- Datos del censo: `genbiodiv/BarrioAbajoTrees_v4` (2023; autorización de uno de los
  investigadores y publicación en iNaturalist) y EPA Barranquilla Verde — Observatorio Ambiental
  (Fases 1 y 2, 2026).
- Modelos 3D y previews: elaboración propia con Sculta; el proyecto nació inspirado en los
  hallazgos de `BarrioAbajoTrees_v4`.
- Mapa base y teselas: OpenFreeMap / OpenStreetMap (ODbL).
