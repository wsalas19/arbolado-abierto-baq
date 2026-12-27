# SEO y metadatos

Qué se publica hoy para buscadores y redes, y qué actualizar cuando cambien los datos.

## Artefactos

| Archivo | Contenido |
| :--- | :--- |
| `public/robots.txt` | Permite el rastreo de todo el sitio y declara el sitemap. |
| `public/sitemap.xml` | Las cuatro URLs públicas: `/`, `/visor/`, `/privacidad/`, `/terminos/`. |
| `public/landing/og-image.jpg` | Imagen social 1200×630 (JPEG, ~124 KB) con la captura real del visor, el logo y las cifras principales. |
| `public/_headers` | Caché de una hora para `robots.txt` y `sitemap.xml`; `/landing/*` ya cubre la imagen social. |
| `index.html`, `visor/index.html`, `privacidad/index.html`, `terminos/index.html` | Metadatos en el `<head>`: `description`, `canonical`, Open Graph, Twitter Card y JSON-LD. |

## Metadatos por página

Todas las páginas comparten `og:site_name`, `og:locale` (`es_CO`), `og:image` (1200×630 JPEG),
`twitter:card` (`summary_large_image`) y `canonical` con el dominio
`https://arboladoabiertobq.wsalas.com`.

- **Landing (`/`)**: `WebSite`, `Person` (William Salas) y `Dataset` con descripción, cobertura
  espacial y temporal, palabras clave, variables medidas, fuentes (`isBasedOn`), condiciones de
  uso y distribución (`trees.json`, `species.json`, `stats.json`).
- **Visor (`/visor/`)**: `WebSite` y `WebApplication` (gratuita, requiere JavaScript y WebGL) que
  referencia al `Dataset`.
- **Legales (`/privacidad/`, `/terminos/`)**: `WebPage` con `isPartOf` al sitio.

## Mantenimiento

Al cambiar cifras, fuentes o fechas:

1. Actualizar `lastmod` en `public/sitemap.xml`.
2. Actualizar `dateModified` en los bloques JSON-LD que correspondan.
3. Regenerar `public/landing/og-image.jpg` si cambian las cifras de la tarjeta.
4. Actualizar la fecha de "Última actualización" de las páginas legales cuando cambie su texto.
5. Verificar que `dist/` incluya `robots.txt` y `sitemap.xml` después de `npm run build`.

## Validación rápida

```bash
curl -s https://arboladoabiertobq.wsalas.com/robots.txt
curl -s https://arboladoabiertobq.wsalas.com/sitemap.xml
curl -s https://arboladoabiertobq.wsalas.com/ | grep -c 'application/ld+json'
```
