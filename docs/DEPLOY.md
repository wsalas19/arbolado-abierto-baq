# Despliegue en Cloudflare

Piloto publicado en <https://arboladoabiertobq.wsalas.com>.

## Decisiones de cómputo

| Decisión | Elección | Por qué |
| :--- | :--- | :--- |
| Producto de hosting | **Workers + Static Assets** | Recomendado por Cloudflare para proyectos nuevos. Los assets se sirven desde el edge y las peticiones a estáticos son gratis e ilimitadas. |
| Cómputo en el edge | **Ninguno**: Worker solo de assets, sin `entrypoint` | Toda la lógica corre en el navegador (MapLibre, Three.js, carga de GLB/JSON). No hay SSR, API, base de datos ni R2. |
| Construcción | **Local**: `npm run build` y `cf deploy ./dist` | El `dist` verificado se sube tal cual; sin Workers Builds por ahora. |
| Dominio | `arboladoabiertobq.wsalas.com` (zona `wsalas.com`) | DNS y TLS administrados por Cloudflare en la misma cuenta; `workers.dev` desactivado para tener una sola URL canónica. |
| Caché y headers | `public/_headers` | Assets con hash (`/assets/*`) inmutables por 1 año; HTML siempre revalida; JSON/GeoJSON y previews con caché corta y `stale-while-revalidate`; headers básicos de seguridad. |
| Dependencias externas | OpenFreeMap se consume desde el navegador | Sin costo ni cómputo en la cuenta; el estilo y los tiles no pasan por el Worker. |
| Escalabilidad futura | Sin cambios aún | Si crece la nube de 78.819 árboles o se dejan los tiles de OpenFreeMap, evaluar R2 + PMTiles o un Worker de caché. |

## Archivos de despliegue

- `cloudflare.config.ts`: nombre del Worker (`arbolado-abierto-baq`), dominio personalizado y `workersDev: false`.
- `public/_headers`: Vite lo copia a `dist/_headers`; Cloudflare lo interpreta al desplegar y no lo sirve como asset.

## Publicar una actualización

```bash
npm run build
cf deploy ./dist
```

La primera vez requiere sesión de `cf` (`cf auth login`) o `CLOUDFLARE_API_TOKEN` en CI.

## Verificación

```bash
curl -sI https://arboladoabiertobq.wsalas.com/ | grep -iE "HTTP/|cache-control|x-content-type"
curl -sI https://arboladoabiertobq.wsalas.com/assets/<archivo-con-hash>.js | grep -iE "HTTP/|cache-control"
```
