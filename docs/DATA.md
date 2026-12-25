# Datos — capas a descargar (MiCiudad)

Proyecto: **Arbolado BQ 3D** · Carpeta destino: `data/raw/`

El servidor de MiCiudad bloquea `curl`/Node directo (Cloudflare 403). Las
descargas en volumen se hacen desde el navegador con la pestaña de MiCiudad
abierta (mismo origen) usando el script de consola de más abajo, o exportando
desde **MiCiudad → Datos**.

## Capas necesarias (revisado tras auditar `green-bq/data/raw/`)

Base: `https://miciudad.barranquilla.gov.co/gis/rest/services`

| # | Prioridad | Archivo destino | Servicio · layer | Features | ¿Hace falta? |
| :- | :--- | :--- | :--- | ---: | :--- |
| 1 | **Alta** | `miciudad_localidades.geojson` | `ordenamiento/unidadesadministrativas` MapServer · **3** | 5 | **Sí** — polígonos oficiales de las 5 localidades; `barrios.geojson` local no cubre todo el distrito (98,7 de 147,9 km²) y 5 barrios no traen localidad |
| 2 | Media | `miciudad_vial.geojson` | `catastro/datosabiertos` FeatureServer · **110** (Nomenclatura vial) | 18.837 | **Recomendada** — trae `tipo_via`/`numero_via`. Respaldo sin descargar: extraer calles de `green-bq/data/raw/walk_graph.graphml` (30.518 nodos / 95.148 aristas) |
| 3 | Deseable | `miciudad_construccion_parteXX.geojson` | `catastro/datosabiertos` FeatureServer · **310** (Construcción) | 296.694 vigentes | **Opcional** — únicos volúmenes 3D reales (altura/pisos). Pesada: bajar por partes **sin `maxAllowableOffset`** (ver nota) |
| — | No | — | `ordenamiento/unidadesadministrativas` · 1 (Barrios) | 191 | Ya está en `green-bq/data/raw/barrios.geojson` (misma capa oficial: mismos campos y conteo) |
| — | No | — | `catastro/datosabiertos` · 320 (Manzana) | 8.292 | Ya está `green-bq/data/raw/estrato_manzanas_ciudad.geojson` (8.287 manzanas, con estrato/barrio/localidad) |
| — | No | — | `catastro/lotes` · 1 | 5.475 | Ya está `green-bq/data/raw/lotes_ciudad.geojson` (5.164) |

Notas de la revisión:

- El mapeo de localidades queda confirmado por los dominios de la capa oficial
  de Barrios: `01` Riomar · `02` Norte - centro histórico · `03` Suroccidente ·
  `04` Suroriente · `05` Metropolitana.
- **Las manzanas no sirven para asignar árboles:** solo 28.093 de 78.819 árboles
  (36 %) caen dentro de un polígono de manzana — el arbolado está en calles y
  separadores. La relación árbol→barrio/localidad sale de los campos del propio
  inventario + `barrios.geojson` (75.206 árboles caen dentro de barrios).
- Las manzanas quedan como **textura/contexto** de bloques (no para asignar
  árboles). `estrato_manzanas_ciudad.geojson` trae 5 geometrías inválidas,
  30 sin estrato y 171 sin localidad; se limpian en el pipeline.
- `barrios.geojson` tiene 5 features sin localidad: Santa Isabel, Vía a Juan Mina,
  Juan Mina y 2 × «Sin nombre» (rural/corregimiento). Los nombres de barrio del
  inventario con variantes (`america`, `andalucia`, `la union`, `san luis`) no
  coinciden con la capa de barrios; se normalizan o se muestran tal cual.
- **OJO con `maxAllowableOffset`:** ArcGIS lo aplica en unidades del CRS de
  salida. Si se pide `outSR=4326` + `maxAllowableOffset=1`, simplifica en
  *grados* y colapsa cada polígono a un punto (se descargó una versión rota
  así; reemplazar los `miciudad_construccion_parte*.geojson` actuales). Usar
  `geometryPrecision=6` (≈ 0,1 m) y **no** `maxAllowableOffset`.
- La capa 310 pesa mucho (~300 mil polígonos). Bajarla **por partes**
  (`porPartes: 50000`). Si no se puede, el pipeline usa las manzanas
  (estrato 1–6) como bloques de contexto con altura uniforme.
- `maxRecordCount = 2000`: el script pagina con `resultOffset`.

## Links de consulta (uno por capa, primer lote)

1. Localidades
```text
https://miciudad.barranquilla.gov.co/gis/rest/services/ordenamiento/unidadesadministrativas/MapServer/3/query?where=1%3D1&outFields=objectid,nombre,identificador&outSR=4326&f=geojson
```

2. Barrios
```text
https://miciudad.barranquilla.gov.co/gis/rest/services/ordenamiento/unidadesadministrativas/MapServer/1/query?where=1%3D1&outFields=objectid,identificador,nombre_barrio,nombre_pieza,localidad,observaciones&outSR=4326&f=geojson
```

3. Nomenclatura vial
```text
https://miciudad.barranquilla.gov.co/gis/rest/services/catastro/datosabiertos/FeatureServer/110/query?where=1%3D1&outFields=objectid,tipo_via,numero_via&outSR=4326&f=geojson
```

4. Manzanas
```text
https://miciudad.barranquilla.gov.co/gis/rest/services/catastro/datosabiertos/FeatureServer/320/query?where=1%3D1&outFields=*&outSR=4326&f=geojson
```

5. Construcción (vigentes; usar paginación con `resultOffset` / script)
```text
https://miciudad.barranquilla.gov.co/gis/rest/services/catastro/datosabiertos/FeatureServer/310/query?where=estado_construccion%3D1&outFields=objectid,identificador,total_pisos,altura_total_construccion,tipo_construccion,estado_construccion&outSR=4326&f=geojson&geometryPrecision=6
```
No agregar `maxAllowableOffset` cuando `outSR=4326` (colapsa las geometrías).

Patrón de paginación para cualquier capa:
```text
...&resultRecordCount=2000&resultOffset=0&orderByFields=objectid+ASC
...&resultRecordCount=2000&resultOffset=2000&orderByFields=objectid+ASC
```

## Script de consola (descarga completa paginada)

Abrir una pestaña en `https://miciudad.barranquilla.gov.co` (por ejemplo el
visor), abrir DevTools → Console y pegar. Descarga cada capa en GeoJSON WGS84
(EPSG:4326). Para la 310 usar `porPartes: 50000` (genera varios archivos).

```js
async function bajarCapa({
  nombre,
  url,
  where = "1=1",
  outFields = "*",
  pageSize = 2000,
  geometryPrecision = 6,
  porPartes = 0,
  camposOrden = "objectid",
}) {
  const descargar = (fs, parte) => {
    const blob = new Blob(
      [JSON.stringify({ type: "FeatureCollection", features: fs })],
      { type: "application/geo+json" }
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = porPartes
      ? `${nombre}_parte${String(parte).padStart(2, "0")}.geojson`
      : `${nombre}.geojson`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
  };

  let offset = 0;
  let parte = 1;
  let total = 0;
  const buffer = [];
  const maxIntentos = 4;

  while (true) {
    const params = new URLSearchParams({
      where,
      outFields,
      returnGeometry: "true",
      outSR: "4326",
      f: "geojson",
      resultOffset: String(offset),
      resultRecordCount: String(pageSize),
      orderByFields: `${camposOrden} ASC`,
    });
    if (geometryPrecision > 0) params.set("geometryPrecision", String(geometryPrecision));

    let j = null;
    for (let intento = 1; intento <= maxIntentos; intento++) {
      try {
        const r = await fetch(`${url}/query?${params.toString()}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        j = await r.json();
        if (j.error) throw new Error(JSON.stringify(j.error));
        break;
      } catch (err) {
        if (intento === maxIntentos) throw err;
        console.warn(`${nombre}: reintento ${intento} en offset ${offset}: ${err.message}`);
        await new Promise((res) => setTimeout(res, 1500 * intento));
      }
    }

    const fs = j.features || [];
    total += fs.length;
    offset += fs.length;
    console.log(`${nombre}: ${total} features (lote ${fs.length}, offset ${offset})`);

    if (porPartes > 0) {
      buffer.push(...fs);
      if (buffer.length >= porPartes) descargar(buffer.splice(0), parte++);
    } else {
      buffer.push(...fs);
    }

    if (fs.length === 0 || fs.length < pageSize) {
      if (buffer.length > 0) descargar(buffer.splice(0), parte);
      break;
    }
  }
  console.log(`${nombre}: listo, ${total} features`);
  return total;
}

// --- Llamadas (comentar las que no se necesiten) ---

await bajarCapa({
  nombre: "miciudad_localidades",
  url: "https://miciudad.barranquilla.gov.co/gis/rest/services/ordenamiento/unidadesadministrativas/MapServer/3",
  outFields: "objectid,nombre,identificador",
});

// Barrios y manzanas NO hacen falta: ya están en green-bq/data/raw/
// (barrios.geojson y estrato_manzanas_ciudad.geojson).

await bajarCapa({
  nombre: "miciudad_vial",
  url: "https://miciudad.barranquilla.gov.co/gis/rest/services/catastro/datosabiertos/FeatureServer/110",
  outFields: "objectid,tipo_via,numero_via",
});

// Pesada (~297 mil). Bajar en partes de 50.000 SIN maxAllowableOffset
// (con outSR=4326 colapsa las geometrías). geometryPrecision=6 ≈ 0,1 m.
// Antes de correrla: borrar los miciudad_construccion_parte*.geojson rotos.
await bajarCapa({
  nombre: "miciudad_construccion",
  url: "https://miciudad.barranquilla.gov.co/gis/rest/services/catastro/datosabiertos/FeatureServer/310",
  where: "estado_construccion=1",
  outFields: "objectid,identificador,total_pisos,altura_total_construccion,tipo_construccion,estado_construccion",
  geometryPrecision: 6,
  porPartes: 50000,
});
```

## Datos ya disponibles en `green-bq/data/raw/` (no hay que descargar)

| Archivo | Uso |
| :--- | :--- |
| `arboles.geojson` | 78.819 árboles (inventario 2017) — capa principal |
| `barrios.geojson` | Barrios locales (191 features; fallback si no se baja el oficial) |
| `barranquilla_boundary.geojson` | Límite distrital |
| `lotes_ciudad.geojson` | 5.164 lotes (contexto alternativo) |
| `estrato_manzanas_ciudad.geojson` | 8.287 manzanas (contexto alternativo) |
| `walk_graph.graphml` | Red vial OSM (respaldo si no se baja la nomenclatura vial) |
