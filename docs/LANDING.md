# Landing en `/` y visor en `/visor/`: arquitectura y contenido

> Estado: implementado (landing `/`, visor `/visor/`, privacidad `/privacidad/`, términos `/terminos/`).

## 1. ¿Vite permite varias páginas?

Sí. Vite soporta **Multi-Page App (MPA)** de forma nativa (no es SPA por obligación). Hoy el
proyecto tiene un solo `index.html` que carga `src/main.ts` (MapLibre + Three.js + datos) y se
sirve como Worker de solo assets en Cloudflare.

Recomendación: pasar a **MPA estática**, sin router:

```
index.html               → landing pública en /
visor/index.html         → map actual en /visor/
privacidad/index.html    → política de privacidad en /privacidad/
terminos/index.html      → términos y condiciones en /terminos/
src/main.ts              → bootstrap del mapa (solo se carga en /visor/)
src/styles.css           → estilos del visor
src/landing.css          → estilos de landing y legales (sin MapLibre/Three)
```

En `vite.config.ts`:

```ts
import { resolve } from 'node:path';

export default defineConfig({
  appType: 'mpa',
  // resto de la config actual (maplibreWorkerPlugin, optimizeDeps, build.target)
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: {
        landing: resolve(__dirname, 'index.html'),
        visor: resolve(__dirname, 'visor/index.html'),
        privacidad: resolve(__dirname, 'privacidad/index.html'),
        terminos: resolve(__dirname, 'terminos/index.html'),
      },
    },
  },
});
```

Puntos importantes:

- En desarrollo, `visor/index.html` se sirve en `http://127.0.0.1:5173/visor/`; en producción
  Cloudflare Static Assets sirve el `index.html` de la carpeta (con `auto-trailing-slash` el
  canonical es `/visor/`, no `/visor`). Enlazar siempre a `/visor/`.
- La landing **no debe importar** `src/main.ts` ni MapLibre/Three: su HTML y CSS propios pesan
  poco y no descargan el bundle grande del visor.
- No hace falta `notFoundHandling: 'single-page-application'`; con MPA un 404 es un 404 real.
- Actualizar `public/_headers`: las reglas de `Cache-Control: public, max-age=0, must-revalidate`
  aplicar a `/`, `/index.html`, `/visor/`, `/visor/index.html`, `/privacidad/`, `/terminos/`; los
  assets con hash siguen inmutables en `/assets/*`; `/censo/*`, `/context/*`, `/previews/*` no cambian.
- SEO: cada HTML con `<title>`, `description`, canonical y `og:*` propios; el contenido de la
  landing queda renderizado en HTML (sin depender de JS) para velocidad y buscadores.
- Alternativa descartada para ahora: SPA con router y una sola entrada; obligaría a compartir
  bundle o cargar el mapa con lazy loading y complica SEO/rendimiento de la landing.

## 2. Contenido de la landing (sin slop de IA)

### Reglas de tono y edición

- Cada afirmación debe estar respaldada por un dato del proyecto o un enlace (fuente, repo, doc).
- Sin superlativos vacíos (“revolucionario”, “potenciado por IA”, “sumérgete”, “descubre la
  magia”), sin emojis decorativos ni frases de relleno.
- Visuales reales: capturas del visor, logos y previews isométricas de Sculta. Nada de fotos de
  stock ni ilustraciones genéricas de árboles.
- Español claro de Colombia, frases cortas, voz activa; el proyecto está en desarrollo y se dice.
- Una sola acción principal por sección: **“Abrir el visor”**. CTAs secundarios: “Ver catálogo
  de especies”, “Revisar datos y fuentes”, “Código en GitHub”.

### Estructura sugerida

1. **Barra superior**: logo + “Arbolado Abierto BAQ”, enlaces a `#censo`, `#datos`, `#fuentes`
   y botón primario “Abrir el visor” → `/visor/`.
2. **Hero**
   - H1: “El arbolado urbano de Barranquilla, árbol por árbol.” (o “38.519 árboles para
     explorar y entender”).
   - Entrada: “Un mapa y catálogo abierto que reúne el censo de Barrio Abajo (2023) y el censo
     de Barranquilla Verde (2026): 38.519 árboles y 178 especies identificadas en cerca de
     3.353 ha con registro georreferenciado.”
   - CTAs: “Explorar el mapa en 3D” (`/visor/`) y “Ver catálogo de especies”.
   - Visual: captura real del visor (Barrio Abajo con puntos, árboles 3D y panel de filtros),
     con pie de foto honesto: “Visor del censo total; zonas sin censo se muestran atenuadas”.
3. **Qué puedes hacer** (3–4 bloques con captura o preview real)
   - **Explorar el mapa**: puntos coloreados por forma de vida (árbol, palmera, arbusto,
     herbácea), modelos 3D por especie en Barrio Abajo, popups con estado y riesgo.
   - **Consultar el catálogo**: 178 especies con nombre científico y común, conteo total,
     preview isométrica y fichas nuevas del censo 2026.
   - **Filtrar por servicios ecosistémicos**: frutal, sombra alta/media, perenne, caducifolio,
     semicaducifolio, nativa, exótica, medicinal, ornamental, maderable, invasora.
   - **Revisar el estado del arbolado**: 546 árboles con riesgo severo, 17.528 moderado y
     19.220 sin riesgo (en los registros donde hay valoración); aclarar que es lectura del censo,
     no dictamen oficial.
4. **El censo en cifras** (tabla o tira de datos verificables)
   - 38.519 árboles · 178 especies identificadas · 36 sin identificación taxonómica · 50
     familias · 3.353 ha de cobertura estimada · 1.256 registros de 2023 + 37.263 de 2026 fuera de Barrio Abajo.
   - Especies principales: Mango (11.665), Palma botella (4.077), Apamate rosa (3.943), Neem
     (2.499), Almendro malabar (2.235).
   - Fecha de corte de los datos: Barrio Abajo 2023 y Barranquilla Verde 2026-10.
5. **Cómo leer los datos / límites** (sección breve, honesta)
   - Cobertura actual: Barrio Abajo y zonas censadas por Barranquilla Verde (Norte - Centro
     Histórico, Suroriente y Riomar); el resto del territorio se ve atenuado en gris.
   - 2023 y 2026 conviven como registros distintos (metodologías y fuentes diferentes); no se
     deduplicaron espacialmente.
   - 36 árboles no tienen identificación taxonómica; hay datos sin estado/riesgo.
   - Las valoraciones de riesgo son del censo de Barranquilla Verde; no sustituyen concepto
     técnico oficial para poda, tala o manejo.
   - Enlace a `docs/MODELS.md`, `docs/ECOSYSTEM_SERVICES.md` y `docs/BARRANQUILLA_VERDE_API.md`.
6. **Fuentes y apertura**
   - Censo Barrio Abajo 2023: `genbiodiv/BarrioAbajoTrees_v4` / iNaturalist.
   - Censo arbóreo 2026: EPA Barranquilla Verde — Observatorio Ambiental (Fases 1 y 2).
   - Modelos 3D: elaboración propia con Sculta; mapa: MapLibre + OpenFreeMap/OpenStreetMap.
   - Enlaces al repo GitHub, a la documentación y a las políticas legales.
7. **Pie**: créditos, contacto, `Privacidad`, `Términos`, estado del proyecto.

### Implementación visual

- Mantener la paleta actual (verde `#2F6B4A`, papel `#EDE6D6`, arena `#F5F0E6`, acentos coral y
  dorado), tipografías Fraunces + Inter y el logo en el panel/landing.
- Landing en HTML + CSS (~ligera), JS mínimo (menú móvil si hace falta); imágenes reales en
  WebP/PNG optimizadas; sin librerías extra.
- Accesibilidad: contraste AA, foco visible, textos alternativos útiles, navegación con teclado.
- SEO/OG: imagen social 1200×630 con captura real; `robots.txt` y `sitemap.xml` sencillos
  cuando existan las rutas; opcional `schema.org/Dataset` con nombre, fecha, cobertura y fuentes.
