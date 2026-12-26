# Piloto — Arbolado Abierto BAQ · Barrio Abajo

## Objetivo

Construir un catálogo y visualización 3D de los árboles de Barranquilla, empezando por
**Barrio Abajo** (localidad **Norte - Centro Histórico**, código `02`, ~85,9 ha), donde se
cuenta con un censo de árboles propio. Antes de integrar y clasificar los árboles, el foco es
un **mapa de contexto 3D** de calidad (edificios, vías, agua, zonas verdes).

## Decisiones de esta iteración

1. **Barrio Abajo confirmado en Norte - Centro Histórico** (`barrios.geojson`: `localidad = 02`;
   `miciudad_localidades.geojson`: identificador `02` = Norte - centro histórico).
2. **Contexto con MapLibre GL JS + OpenFreeMap (`liberty`)**:
   - Edificios 3D (`fill-extrusion`), vías, agua, parques, etiquetas y POIs desde teselas
     vectoriales de OpenStreetMap; sin API key ni límites de tasa.
   - Estilo re-coloreado a la paleta del proyecto (fondo arena, agua turquesa, edificios crema,
     vías cálidas).
   - Mucho más cerca del look f4map/map3d que el render Three.js propio, que queda archivado en
     `archive/threejs-v0/`.
3. **Capas propias de contexto** (`public/context/`, generadas por `scripts/prepare_context.py`):
   - `barrio_abajo.geojson` — límite del barrio (1 polígono).
   - `verde.geojson` — 144 zonas verdes (espacio público efectivo + corredores verdes) que
     intersectan Norte - Centro Histórico.
   - `agua.geojson` — 9 cuerpos de agua.
   - `mask_fuera_cobertura.geojson` — máscara gris en bandas concéntricas fuera del enclosure de cobertura arbórea (generada por `scripts/prepare_bv_trees.py`).
   - `meta.json` — resumen para la UI.
4. **Capa nueva de manzanas (`Manzanas_del_Distrito_de_Barranquilla_20261225.geojson`)**:
   - 8.176 polígonos (vs. 8.287 de la capa anterior); 8.151 códigos coinciden con
     `estrato_manzanas_ciudad.geojson`; 2 inválidas (vs. 5).
   - No trae barrio, localidad ni estrato (solo `codigo`, `barrio_cod`, `shape_area`, etc.);
     se puede enriquecer por código desde la capa anterior. Sirve como geometría oficial
     actualizada, pero para el contexto 3D con MapLibre no es imprescindible porque los
     edificios vienen de OpenStreetMap. Se deja en `data/raw/` para el pipeline de datos.
5. **Datos del censo de árboles**: repo `genbiodiv/BarrioAbajoTrees_v4` (1.256 registros,
   81 especies, 68 géneros, 30 familias; censo 2023; 86 ha).
6. **Árboles 3D en el mapa**: el censo se dibuja con una capa personalizada de MapLibre +
   Three.js (`src/trees3d.ts`), con instanciación por especie (`InstancedMesh` por slug,
   solo árboles cerca de la cámara) y toggle **“Árboles 3D”** en el panel. Las **12 especies
   dominantes** (Lotes A, B y C) ya tienen modelo Sculta propio; el resto cae a
   `generico_redondo.glb` hasta completar las 69 especies menores.

## Despliegue

- La app es estática y está publicada en Cloudflare Workers + Static Assets en
  <https://arboladoabiertobq.wsalas.com> (ver `docs/DEPLOY.md`): `dist/` pesa ~4,4 MB
  (JS ~420 KB gz, CSS ~14 KB gz, fuentes y modelos GLB aparte).
- Los datos pesados (teselas, censo, modelos) no deben viajar dentro del bundle principal:
  - corto plazo: OpenFreeMap directo + GeoJSON propios pequeños en `public/context/`.
  - siguiente: generar un `barranquilla.pmtiles` propio (Protomaps CLI) para Barrio Abajo /
    ciudad y servirlo desde Cloudflare R2; el frontend lo lee con `pmtiles`/MapLibre.
  - datos de árboles y atributos: archivo aparte en R2 o en `/data/` con carga diferida.

## Pendiente

- Modelos de las 69 especies menores y nube de 78.819 árboles sin clasificar con el genérico.
- Catálogo y ficha por especie en la UI (drawer) y filtro por servicios ecosistémicos.
- Evaluar teselas propias (PMTiles en R2) y estilos por zona.
- Página "Acerca de" dedicada cuando crezca la información del proyecto.
