# Diseño — Arbolado Abierto BAQ

Referencia viva del sistema visual del sitio (landing `/`, visor `/visor/`, páginas legales y formulario `/aportar/`). Los valores salen del código: si algo cambia en CSS, se actualiza aquí. Los tokens y patrones base viven en `src/landing.css`; el visor añade su propio conjunto en `src/styles.css`.

## 1. Marca y tono

- **Idea:** censo abierto y legible del arbolado urbano de Barranquilla. Papel cálido, verde bosque y tipografía editorial (serif para títulos, sans para interfaz).
- **Sensación:** sobria, científica y cercana; sin adornos, sin tarjetas decorativas, sin animaciones llamativas.
- **Jerarquía:** un solo botón primario relleno por vista; el resto son botones fantasma o enlaces. Los datos mandan: cifras en serif, etiquetas pequeñas en sans.
- **Mesura:** una sola capa de bordes (hairlines), sombras solo en elementos flotantes (visor, marco del hero, menús flotantes). Sin `hover` con desplazamiento ni escalado.

## 2. Color

Tokens de `src/landing.css` (landing, legales, `/aportar/`):

| Token | Claro | Oscuro (`html[data-theme='dark']`) |
| --- | --- | --- |
| `--paper` | `#ede6d6` | `#101713` |
| `--paper-light` | `#f6f1e7` | `#17211b` |
| `--card` | `#fbf8f2` | `#1c2820` |
| `--ink` | `#1c2a21` | `#f1eadc` |
| `--ink-2` | `#445248` | `#c2ccc1` |
| `--ink-3` | `#737d73` | `#8e9c91` |
| `--line` | `rgba(28, 42, 33, 0.14)` | `rgba(241, 234, 220, 0.13)` |
| `--line-strong` | `rgba(28, 42, 33, 0.24)` | `rgba(241, 234, 220, 0.26)` |
| `--green` | `#2f6b4a` | `#84c99d` |
| `--green-bright` | `#3e8a5d` | `#9ad7b0` |
| `--coral` | `#cf5f3c` | `#f08a67` |
| `--gold` | `#d9a441` | `#e4b75c` |
| `--shadow` | `0 24px 70px rgba(46, 38, 20, 0.16), 0 3px 10px rgba(46, 38, 20, 0.06)` | `0 24px 70px rgba(0, 0, 0, 0.45), 0 3px 10px rgba(0, 0, 0, 0.26)` |

Semántica de botones en oscuro: primario `#7fc397` / hover `#97d6ac` con texto `#101713`; fantasma `rgba(255, 255, 255, 0.04)` sobre `--card` en hover.

Tokens del visor (`src/styles.css`): `--sand #ede6d6`, `--sand-light #f5f0e6`, `--ink-2 #46544a`, `--ink-3 #788278`, `--line rgba(28, 42, 33, 0.12)`, `--line-strong rgba(28, 42, 33, 0.22)`, `--gold #dfae45`, `--card rgba(250, 247, 240, 0.9)`, `--card-solid #faf7f0`, `--shadow 0 18px 48px rgba(46, 38, 20, 0.16), 0 2px 6px rgba(46, 38, 20, 0.06)`, `--radius 20px`. En oscuro: `--sand #101713`, `--sand-light #17211b`, `--card rgba(24, 34, 28, 0.9)`, `--card-solid #18221c`, `--line rgba(241, 234, 220, 0.14)`, `--line-strong rgba(241, 234, 220, 0.28)`. Cristal: borde `rgba(255, 255, 255, 0.65)` (claro) o `rgba(255, 255, 255, 0.12)` (oscuro).

Colores de datos (claro / oscuro):

- Riesgo en landing: severo `--coral`, moderado `--gold`, ninguno `--green`, desconocido `#c9bfae` / `#6f7d72`. Barras y puntos de riesgo usan marcas cuadradas (`border-radius: 2px`), no círculos.
- Servicios (chips y `svc-tag`): alimento `rgba(223,174,69,0.22)` + `#7a5410` (oscuro `rgba(228,183,92,0.2)` + `#f0cf8a`); sombra/nativo `rgba(47,107,74,0.13)` + `#23533a` (`#a6dcb9`); follaje `rgba(110,120,110,0.13)` + `#505b51` (`#bfd0c4`); exótica `rgba(140,130,110,0.15)` + `#6b6355` (`#d3c7b1`); medicinal `rgba(207,95,60,0.14)` + `#9a4429` (`#f3aa8c`); ornamental `rgba(132,98,160,0.14)` + `#644a7b` (`#cfb4e6`); alerta `rgba(190,60,45,0.16)` + `#8f2d20` (`#f5a59a`).
- Puntos del censo en el mapa: claro árbol `#2f6b4a`, palma `#1f7a6e`, arbusto `#c08a34`, hierba `#8a9a4c`, halo `#fbf7ee`; oscuro árbol `#63b586`, palma `#3aa99b`, arbusto `#d7a34c`, hierba `#a8bb63`, halo `#0e1612`. Opacidad `0.92` / `0.95`.

## 3. Tipografía

- **Serif:** `Fraunces Variable` (`--serif`), pesos 540–560, `letter-spacing: -0.02em`. Títulos, cifras de estadísticas, marcas y nombres de especies.
- **Sans:** `Inter Variable` (`--sans`), interfaz completa: cuerpo, navegación, botones, etiquetas, ayudas, errores y controles de formulario. El visor usa 14px de base (`line-height: 1.5`); el sitio público 16px (`line-height: 1.6`).
- Ambas fuentes se importan con `@fontsource-variable/fraunces` e `@fontsource-variable/inter` en cada entrada (`src/landing.ts`, `src/legal.ts`, `src/aportar.ts`, `src/main.ts`).

| Uso | Tamaño | Peso / notas |
| --- | --- | --- |
| Hero landing `h1` | `clamp(2.45rem, 5vw, 4.55rem)` | 540, lh 0.98, máx. 12ch |
| `h1` legal y `/aportar/` | `clamp(2.2rem, 4.6vw, 3.5rem)` | 540, lh 1.0–1.02; móvil ≤520 `clamp(2rem, 10vw, 2.75rem)` |
| Sección landing `h2` | `clamp(2rem, 3.6vw, 3.15rem)` | 540, lh 1.04 |
| Sección legal y `/aportar/` `h2` | `24px` | 560, lh 1.15; ≤760 `21px`; ≤520 `19.5px` |
| Cifra de estadística | `clamp(1.9rem, 3.4vw, 2.9rem)` | 540, lh 1 |
| `h2` del drawer del visor | `30px` | 540, lh 1.03 |
| `h1` del panel del visor | `29px` | 540, lh 1 |
| Nombre de especie en tarjeta | `15.5px` | 560, lh 1.15; cifra `22px` 560 |
| Cuerpo / lede | 16px / 15–17px | lh 1.6; legal 14px lh 1.7 (≤760 13.5px, ≤520 13px) |
| Etiqueta de campo | `13px` | 600, lh 1.4 |
| Campo de formulario | `14px` | Inter, lh 1.4 |
| Ayuda / error | `12px` | ayuda `--ink-3`; error 600 `--coral` |
| Botón | `13px` | 600; `--lg` `14px`; visor `12px` 550 |
| Navegación / footer | `12.5px` / `11–12px` | 550; créditos `--ink-3` |

## 4. Espaciado, bordes, radios y sombras

- **Escala:** 4 / 8 / 12 / 16 / 24 / 32 / 40 px. Ritmo de secciones: `clamp(58px, 8vw, 108px)` en landing; 32–40 px entre secciones legales y de `/aportar/`.
- **Anchos:** landing y visor `--max: 1180px`; legal y `/aportar/` `820px`. Padding lateral `clamp(18px, 4vw, 32px)` (móvil 16px).
- **Hairlines:** `1px solid var(--line)` para separadores internos; `--line-strong` para bordes estructurales (cabecera, footer, barra de stats, acciones). No se apilan bordes ni se usan tarjetas dentro de tarjetas.
- **Radios:** pills `999px` (botones, chips, campos de búsqueda del drawer); paneles y drawer de vidrio `20px` (`--radius`); secciones papel `28px`; cajas de aviso, entradas y listbox `10–12px`; `2px` en barras y marcas de datos; `50%` en el botón de tema y puntos de capa.
- **Sombras:** solo en superficie flotante (panel, viewbar, drawer, botón de catálogo, marco del hero, popups, listbox del combobox). El contenido editorial (tarjetas, formularios, avisos) no lleva sombra.
- **Transiciones:** 150–180 ms `ease` en fondo, borde y color; drawer `0.35s cubic-bezier(0.22, 0.8, 0.24, 1)`; sin `transform` en hover.

## 5. Botones

- `.btn`: pill, `min-height: 42px`, `padding: 10px 18px`, 13px/600, `gap: 8px`, `white-space: nowrap`.
- `.btn--primary`: relleno `--green`, texto `#f8f4ea` (hover `#24563b`; oscuro `#7fc397`/`#101713`). **Uno por vista**: hero de landing (“Abrir el visor”), cierre legal (“Abrir el visor”) y envío de `/aportar/` (“Enviar aporte”). El header usa fantasma.
- `.btn--ghost`: borde `--line-strong`, fondo translúcido, texto `--ink`; hover borde `--green` y fondo `--card`. Acciones secundarias: guardar/olvidar clave, limpiar formulario, consultar estado, aportar otro árbol, CTA del header.
- `.btn--lg`: `min-height: 50px`, `padding: 13px 24px`, 14px.
- En el visor `.btn` es más compacto (`8px 13px`, 12px/550, transparente, hover tinte) y los filtros son `.chip` con `aria-pressed` (activo = `--green` + texto claro).
- Foco: `outline: 2px solid var(--green-bright); outline-offset: 2px` en sitio público; `2px solid var(--coral)` en el visor.

## 6. Formularios, avisos y combobox (`/aportar/`)

- **Estructura:** una sola columna de 820px; secciones `<section aria-labelledby>` con `h2` serif 24px, `border-top: 1px solid var(--line)` y `padding-top: 32px` / `margin-top: 40px`; sin tarjetas ni numeración. La primera sección tras la cabecera no lleva borde superior.
- **Campos:** etiqueta 13px/600; control de `44px` mínimo (`padding: 10px 12px`, radio 10px, borde `--line-strong`, fondo `--card` claro / `--paper-light` oscuro); ayuda 12px `--ink-3`; error 12px/600 `--coral`; obligatorio con `*` `--coral` y `aria-hidden`; `aria-invalid` pinta el borde `--coral`. Rejilla de dos columnas con `gap: 16px 24px` (una columna ≤720px). Checkboxes nativos de 18px con `accent-color: var(--green)`.
- **Estado de clave:** input `type="password"`; estado en texto 12px/600 (`Clave guardada en esta pestaña.` / `Clave no guardada en esta pestaña.`), verde cuando hay clave guardada en `sessionStorage`.
- **Combobox de especies (ARIA 1.2):** `input[role="combobox"]` visible + `input[type="hidden" id="species"]` con el valor canónico + `ul[role="listbox"]`. Opción: nombre común 600, nombre científico en cursiva `--ink-2`, familia 12px `--ink-3`; activa con tinte verde (`rgba(47,107,74,0.1)` / `rgba(132,201,157,0.16)`). Máximo 50 resultados con nota de coincidencias; estado visible solo para carga/error y región `role="status"` oculta para el conteo. Teclado: flechas, Home/End, Enter selecciona, Escape cierra y restaura la etiqueta, Tab cierra.
- **Avisos:** solo los avisos y el chip de token llevan borde y fondo. `.notice` radio 12px, 13px lh 1.55; `.notice--warn` tinte coral suave y borde `rgba(207, 95, 60, 0.55)`; `.notice--error` borde `--coral`. El resumen de errores usa `role="alert"` y recibe foco.
- **Recibo:** panel de sección con `dl.receipt-data` (`max-content` + `1fr`, 14px) y `.receipt-token` como chip `user-select: all` con borde `--line` y fondo `--paper-light`.
- **Sin estilos inline:** CSP estricta en `/aportar/` (`script-src 'self'`, `style-src 'self'`, sin `unsafe-inline`).

## 7. Cabecera, footer y tema

- `.site-header`: `max-width: 1180px`, `padding: 18px clamp(18px, 4vw, 32px)`, flex espacio entre; marca con logo 34px + texto serif 20px/560 y `BAQ` en `--green` cursiva; enlaces 12.5px/550 `--ink-2`; CTA fantasma y botón de tema.
- `.site-footer`: `margin-top: clamp(54px, 8vw, 90px)`, `padding: 24px clamp(18px, 4vw, 32px) 32px`, borde superior `--line-strong`; marca serif 16px, créditos 11px `--ink-3`, navegación 12px/550. En el visor no hay footer.
- `.theme-toggle`: círculo de 38px, borde `--line-strong` en sitio público / cristal en visor; iconos sol/luna según `html[data-theme]`; `aria-pressed` y etiqueta “Cambiar a modo oscuro/claro”.
- Tema: `src/theme.ts` guarda `arbolado-abierto-baq:tema` en `localStorage`, cae a `prefers-color-scheme`, aplica `data-theme` en `<html>` y actualiza `meta[name="theme-color"]` (`#ede6d6` / `#101713`). En el visor hay un script de arranque inline para evitar el destello.

## 8. Patrones de landing (`/`)

- **Hero:** dos columnas (`1.02fr / 0.98fr`), `h1` a 12ch, lede 54ch, acciones primaria + fantasma; marco 16:10 rotado `1.2deg`, radio 22px, borde blanco 0.6, sombra, con el spot del árbol superpuesto.
- **Stats:** cuatro columnas con bordes superior/inferior `--line-strong` y separadores `--line`; cifra serif y etiqueta 11.5px `--ink-3`.
- **Secciones:** `section` con `section__head` (máx. 640px) y `section--paper` (fondo `--paper-light`, radio 28px, borde blanco 0.55).
- **Barras de especies:** lista de filas `nombre | pista | conteo`; pista de 8px con radio 2px, relleno `--green` y fondo `rgba(28, 42, 33, 0.09)`; nombre serif 15px con científico en cursiva y familia 10.5px.
- **Riesgo:** barra apilada de 16px con radio 2px y segmentos coral/oro/verde/neutro; leyenda con puntos cuadrados de 8px.
- **Fuentes:** rejilla de dos columnas con hairline superior, título serif 19px, descripción 12.5px y enlace verde subrayado. Cierre con borde superior y CTA fantasma.

## 9. Patrones del visor (`/visor/`)

- **Topbar:** logo 46px + botón de catálogo pill con contador + botón de tema; panel fijo a la izquierda.
- **Panel:** `312px` de ancho, `top: 82px`, radio 20px, fondo `--card` con `backdrop-filter: blur(18px) saturate(1.2)`, `max-height: calc(100vh - 160px)`; `h1` 29px; lede 12.5px; interruptores de capa de 28×16px con punto de color de 8px; filtros `.chips` de 10.5px/600; estado de filtro en tinte verde.
- **Viewbar:** pill flotante abajo a la izquierda con botones de cámara (incluye “Vista 3D”).
- **Catálogo (drawer):** `min(400px, 100vw)`, fondo `--card-solid`, cabecera `h2` 30px, buscador pill, tarjetas de especie con miniatura 72px, nombre serif 15.5px, etiquetas `svc-tag` de 9px y conteo serif 22px; pie con nota 10px.
- **Popups y atribución:** popup radio 12px, 12px lh 1.45; atribución 10.5px sobre `rgba(250, 247, 240, 0.85)` (oscuro `rgba(24, 34, 28, 0.86)`).
- **Carga:** overlay `--sand` con logo 76px, marca serif 30px, barra de 170×3px animada y texto 12px.
- **Mapa claro:** fondo `#f0eadc`, parques `#cfe1bf` (0.72), agua `#93c4c7`, bosque `#b9d3ad`, césped `#d5e5c6`, edificios `#e9e1d2`, vías `#fdfaf3` / `#f3e3bd` / `#eed8a4` / `#e8c28c`.
- **Mapa oscuro:** fondo `#101713`, parques `#1c372a`–`#234330`, agua `#1a4b56`, edificios `#24342c`, vías `#2c3d34`–`#6a5335`, etiquetas `#c2ccc1` / `#8e9e92` con halo `#101713`.
- **Capas piloto:** barrio `#2f6b4a` (oscuro `#84c99d`); verde `#7fb069`/`#5f9a66` (oscuro `#4c8f63`/`#3c7c5c`); agua `#7fb6bb` (oscuro `#2b6d79`); máscara `#767c78` (oscuro `#070b09`).
- **Luces 3D:** hemisférica cielo `#fff8ea`, suelo `#77836a`, intensidad 2.4 (oscuro `#bcd8c6` / `#24332c`, 2.25); direccional `#fff1d8`, 2.2, en `(-0.45, 0.55, 1)` (oscuro `#d7e6dc`, 2.0).
- **Móvil (≤760px):** el panel pasa a hoja inferior colapsada por defecto (`left/right: 10px`, `bottom: 64px`, radio 18px, `max-height: min(58vh, 520px)`), topbar a 10px, viewbar a 10px, drawer a ancho completo y atribución arriba a la derecha.

## 10. Responsive

- **Landing:** 1080 (hero), 980, 820, 760 (stats/nav), 520, 460 (ajustes de hero y barras).
- **Legal:** 760 (cabecera 104px, cuerpo 13.5px, `h2` 21px), 520 (82px, cuerpo 13px, `h2` 19.5px, botones a ancho completo).
- **Aportar:** 760 (padding 16px, `h2` 21px), 720 (rejillas a una columna, acciones de clave sin padding superior), 520 (secciones 32/24px, `h2` 19.5px, `dl` a una columna), 380 (padding lateral 12px).
- **Visor:** 760 (hoja inferior, drawer completo, atribución reubicada).

## 11. Movimiento y accesibilidad

- **Foco visible:** `:focus-visible` con contorno de 2px (verde brillante en sitio público, coral en visor) y `outline-offset: 2px`.
- **Saltar al contenido:** `.skip-link` visible al enfocar en landing, legales y `/aportar/`.
- **Semántica:** un `h1` por página, secciones con `aria-labelledby`, `<header>/<nav>/<main>/<footer>`, `role="application"` en el mapa con etiqueta, `lang="es-CO"`.
- **Anuncios:** `role="status"` / `aria-live="polite"` para guardado de clave, aviso de duplicado, recibo y estado; `role="alert"` para el resumen de errores; `aria-invalid` + `aria-describedby` en campos; combobox con `aria-expanded`, `aria-controls`, `aria-activedescendant`.
- **Movimiento reducido:** `prefers-reduced-motion: reduce` desactiva animaciones y transiciones en el visor, quita `scroll-behavior: smooth` en landing y `/aportar/`.
- **Contraste:** texto principal `--ink` sobre `--paper`/`--card`; textos secundarios solo con `--ink-2`/`--ink-3` en tamaños ≥12px; primario `#2f6b4a` con texto `#f8f4ea`; en oscuro `#7fc397` con `#101713`.
- **Teclado:** todos los controles son nativos o botones; el combobox se opera sin ratón; el drawer y las capas del visor son enfocables.

## 12. Escritura e interfaz (unslop)

- **Voz:** español de Colombia, sobria y concreta. Sin eslóganes, sin “eyebrows” decorativos, sin numerar pasos si no hay un orden real (un formulario en scroll no es un asistente).
- **Sin jerga de implementación en la UI:** nada de `sessionStorage`, `localStorage`, `Authorization: Bearer`, scopes, `idempotente`, tokens técnicos ni nombres de encabezados HTTP. Se dice “Se guarda solo en esta pestaña y se borra al cerrarla”.
- **Un nombre por cosa:** “aporte”, “especie”, “forma de vida”, “clave de invitación”, “token de recibo”, “barrio”, “emplazamiento”.
- **Puntuación:** sin guiones largos (`—`) ni uniones con `·`; usar dos puntos, puntos o “a” para rangos. Los identificadores y nombres van en `span` separados, no concatenados con guiones.
- **Errores:** qué pasó y qué hacer, sin culpar al usuario. Mensajes de permisos en lenguaje llano (“La clave no tiene permiso para enviar aportes.”).
- **Avisos no bloqueantes:** un fallo de verificación dice “No se pudo verificar…” y nunca insinúa que no haya duplicado. Los estados se limpian en cuanto la entrada cambia.
- **Enums legibles:** estados y motivos de revisión se muestran en español (`incomplete` → “Información incompleta”, `duplicate` → “Duplicado”, `off_topic` → “Fuera de alcance”, `invalid` → “No válido”, `other` → “Otro”).
- **Fechas y números:** ISO (`AAAA-MM` o `AAAA-MM-DD`) en datos; cifras tabulares (`font-variant-numeric: tabular-nums`) y formato es-CO en textos.

## 13. Mapa de archivos

- `src/landing.css` — tokens claro/oscuro, botones, header, footer, hero, stats, secciones, barras, riesgo, fuentes, tema.
- `src/legal.css` — maquetación legal 820px, cabecera con spot, caja legal, acciones.
- `src/aportar.css` — formulario en secciones, campos, combobox, avisos, recibo y estado.
- `src/styles.css` — visor: topbar, panel, drawer, chips, mapa, popups, viewbar y hoja móvil.
- `src/theme.ts` — tema persistente y `prefers-color-scheme`.
- `src/landing.ts`, `src/legal.ts`, `src/aportar.ts` — entradas de cada página; `src/aportar-logic.ts` — validación, payload, duplicados y búsqueda de especies.
- `src/main.ts` — mapa MapLibre, paletas claro/oscuro, capas, filtros, catálogo y viewbar.
- `src/trees3d.ts` — capa Three.js de árboles 3D y luces.
- `index.html`, `visor/index.html`, `privacidad/index.html`, `terminos/index.html`, `aportar/index.html` — plantillas MPA.
- `public/_headers` (CSP y caché), `public/sitemap.xml`, `public/robots.txt`.
