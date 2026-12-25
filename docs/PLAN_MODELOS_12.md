# Plan — 12 modelos 3D predominantes (Sculta)

Especies que concentran el **75,2 %** del censo de Barrio Abajo (945 de 1.256 individuos).
Cada especie tendrá su archivo `models/species/<slug>.sculta` (el `slug` ya existe en
`public/trees/species.json`) y su GLB en `models/out/<slug>.glb`.

## 1. Criterios comunes

- **Unidad y origen:** metros reales, Z-up en Sculta (el GLB sale Y-up), base del tronco en
  `z = 0`, sin desplazamiento en X/Y.
- **Escala canónica:** la altura no necesita ser milimétricamente exacta (±10–15 % respecto a
  la tabla §3): debe leerse acorde al contexto urbano y a las demás especies. En el mapa, cada
  individuo escala su modelo con `escala = clamp(ESTH / H, 0,05, 1,25)` (si `ESTH` falta, se
  usa la altura madura de la especie). El mínimo es pequeño a propósito: antes 0,45 inflaba
  árboles jóvenes (p. ej. una ceiba de 4,7 m se dibujaba de 14,3 m) y se veían gigantes.
  *Ceiba pentandra* tiene además un tope de escala de 0,75 (≈23,9 m) porque el censo le asigna
  la altura madura de 45,7 m y el modelo se veía desproporcionado frente a los edificios.
- **Avance:** la columna `status` de `models/manifest.json` registra qué modelos están hechos.
  Lotes A, B y C completos (12 de 12, versión v3 aprobada por el auditor): *Adonidia merrillii* (6,6 m), *Roystonea regia* (16,6 m),
  *Plumeria obtusa* (4,2 m), *Gliricidia sepium* (8,2 m), *Mangifera indica* (13,8 m),
  *Azadirachta indica* (14,0 m), *Plectrocarpa arborea* (10,0 m), *Guaiacum officinale* (8,1 m),
  *Ficus benjamina* (11,9 m), *Tabebuia rosea*, *Terminalia catappa* y *Ceiba pentandra*
  + `generico_redondo` (9,4 m). Integrados en el mapa vía capa Three.js instanciada por especie.
- **Escena multiparte (`--scene`):** partes separadas `tronco`, `copa` y `flor` (si aplica),
  cada una watertight con `--strict`. Sin booleanas entre tronco y copa.
- **Presupuesto (v3 aprobada):** ~1.200–3.800 triángulos por modelo y 40–120 KB de GLB
  (con la excepción de *Roystonea regia*, ~8.200 tris / ~70 KB, aprobada por su silueta de
  palma). La **simplificación es una optimización posterior, no un bloqueador**: el auditor
  aprobó estos conteos. Cuando se retome, la prioridad es *Roystonea regia*, luego *Neem*
  (*Azadirachta indica*) y *Mango* (*Mangifera indica*). Hasta 4 materiales (`bark`, `leaf`,
  `leaf2`, `flower`) y sin tope rígido de partes. Se prioriza una silueta fiel: frondas y
  `sheet` (cinta con grosor), ramas con `tube`, troncos con `cone`/`revolve`. Malla `flatShading`
  (estética maqueta, coherente con MapLibre).
- **Paleta:** corteza marrón grisácea (`#6e5138` a `#8a8578`, el gris para palmas/Ficus);
  follaje verde por especie (de `#1F5A3F` oscuro a `#5F9A66` claro); flores solo en las
  especies que las muestran (rosa, blanco, azul, amarillo-naranja).
- **Preview:** `--strict --scene --render models/previews/<slug>.png --size 640` (4 vistas) y
  revisión visual contra la referencia antes de exportar.
- **Referencia de cada especie:** ficha corta con silueta, copa, tronco, color y floración
  (ver `docs/MODELS.md` §Prioridad 1 para enlaces).

## 2. Kit de macros Sculta

Para no repetir geometría, cada `.sculta` define macros locales con `_`:

```sculta
# tronco cónico (base r0, punta r1, altura h)
def _trunk(r0, r1, h) = cone(r0, r1, h, segs=8, z0=0)
# rama inclinada entre dos puntos con radio decreciente
def _branch(a, b, r) = tube([a, b], r=r)
# masa de copa: icosphere subdiv 1 escalada y movida
def _blob(r, sx, sy, sz, x, y, z) = icosphere(r, subdiv=1) | scale(sx, sy, sz) | move(x, y, z)
# fronda de palma achatada (icosphere subdiv 0)
def _frond(l, w, t) = icosphere(1, subdiv=0) | scale(l, w, t)
```

Convenciones de color (`mat`): `bark`, `leaf` y `flower`; se reutiliza el mismo nombre en
todas las especies para que el loader agrupe por material.

## 3. Fichas de construcción (las 12 dominantes)

| # | Especie · común | Ind. | Modelo (H × W) | Receta Sculta | Tris aprox. |
| :-: | :--- | --: | :--- | :--- | --: |
| 1 | *Mangifera indica* · Mango | 207 | 16 × 14 m | Tronco `cone(0.55→0.32, 5.5 m)`. 3 ramas `tube` ascendentes hasta 7,5 m. Copa: 5 `_blob` subdiv 1 (central 3,8 m + 4 laterales de 2,6–3,0 m entre y 9 y 12 m). Follaje verde oscuro denso (`#2F6B45`). Sin flor. | ~520 |
| 2 | *Tabebuia rosea* · Apamate rosa | 174 | 20 × 12 m | Tronco `cone(0.45→0.26, 7 m)`. 3–4 ramas ascendentes. Copa ovalada más alta que ancha: 4 `_blob` subdiv 1 apilados (y 12–17 m). Parte `flor`: 6–8 `icosphere` subdiv 0 rosados (`#E57FA4`) incrustados en el borde superior de la copa. Follaje verde medio. | ~560 |
| 3 | *Adonidia merrillii* · Palma de Manila | 120 | 7 × 4,8 m | Tronco anillado: `cone(0.16→0.12, 5,2 m)` + capitel verde `cone(0.14→0.24, 1,2 m, z0=5,2)`. 8–10 frondas `_frond(2,4, 0,32, 0,10)` radiales con caída de 25–35° (rotación Y y Z), dos longitudes alternas. Follaje verde medio oscuro. | ~260 |
| 4 | *Terminalia catappa* · Almendro malabar | 110 | 18 × 16 m | Tronco `cone(0.60→0.35, 7,5 m)` recto. Tres pisos horizontales (y 8, 11, 13,5): 2–3 `_blob` achatados por piso (`scale ≈ 2,6 × 0,45 × 2,4`) desplazados radialmente, más un `_blob` superior pequeño. El perfil escalonado es la seña de la especie. Dos tonos de verde (haz oscuro / envés claro) opcionales. | ~620 |
| 5 | *Azadirachta indica* · Neem | 83 | 15 × 12 m | Tronco `cone(0.36→0.22, 5 m)`. Copa redonda muy densa: 5 `_blob` subdiv 1 (central 3,4 m + 4 laterales de 2,4 m). Follaje verde claro brillante (`#4E8F55`). | ~480 |
| 6 | *Plumeria obtusa* · Frangipani blanco | 52 | 5,5 × 5 m | Tronco corto `cone(0.22→0.18, 1,4 m)`; 4–5 ramas gruesas y divergentes (`tube`, r 0,10→0,07) que abren en abanico hasta y 3,2. Roetas de hojas: `_blob` aplanados (`1,0 × 0,5 × 1,0`) en cada punta. Parte `flor`: 4–5 `icosphere` subdiv 0 blancos (`#F5F0E4`) con centro amarillo opcional. | ~380 |
| 7 | *Plectrocarpa arborea* · Guayacán de bola | 46 | 12 × 9 m | Tronco `cone(0.35→0.20, 4 m)` con bifurcación baja (2 ramas `tube`). Copa globosa ancha: 4–5 `_blob` subdiv 1 (central 3,1 m + laterales 2,0 m). Follaje verde medio oscuro. Parte `flor` opcional: 3–4 `icosphere` subdiv 0 amarillo-naranja (`#E8A63C`). | ~480 |
| 8 | *Ficus benjamina* · Laurel de la India | 41 | 13 × 11 m | Tronco `cone(0.42→0.26, 4,5 m)` gris claro (`#8A8578`) + 3 raíces aéreas `tube` finas. Copa en cúpula con faldón: 4 `_blob` subdiv 1 arriba y 5–6 `_blob` subdiv 0 alargados verticalmente colgando del borde (y 6–8 m). Follaje verde oscuro. | ~520 |
| 9 | *Roystonea regia* · Palma real | 40 | 22 × 7 m | Tronco alto liso gris (`#8A8578`): `cone(0.30→0.22, 14 m)`, con 3–4 anillos insinuados (pequeños `cyl` de 0,03 m de alto) + capitel verde hinchado (`cone(0.22→0.38, 1,8 m, z0=14)`). 9–10 frondas largas `_frond(3,2, 0,30, 0,10)` muy arqueadas desde el capitel. | ~320 |
| 10 | *Guaiacum officinale* · Guayacán negro | 30 | 8 × 7 m | Tronco bajo y nudoso `cone(0.26→0.18, 2 m)` + 3 ramas cortas. Copa redondeada densa: 4 `_blob` subdiv 1 (central 2,2 m + laterales 1,6 m). Parte `flor`: 4 `icosphere` subdiv 0 azul-lila (`#7C93D8`). Follaje verde oscuro. | ~420 |
| 11 | *Ceiba pentandra* · Ceiba | 23 | 32 × 20 m | Tronco con contrafuertes: `revolve` de perfil acampanado (r 1,7 en base → 0,75 a 4 m → 0,60 a 10 m). 3–4 ramas gruesas casi horizontales a y 13–17 m. Copa en dos pisos de paraguas: 6 `_blob` subdiv 1 muy achatados (`4,5 × 0,8 × 4,5`) en y 16–22. Follaje verde medio. | ~650 |
| 12 | *Gliricidia sepium* · Cacahuananche | 19 | 9 × 8 m | Tronco esbelto `cone(0.22→0.14, 3 m)`; 3–4 ramas ascendentes y abiertas (`tube`). Copa aireada: 4 `_blob` subdiv 1 pequeños (1,4–1,8 m) separados, dejando ver ramas. Parte `flor`: 4 `icosphere` subdiv 0 rosa claro (`#E8A0B4`). Follaje verde claro. | ~450 |

Los valores de `H × W` son la talla adulta de referencia (no la de cada individuo). El modelo
no cambia por individuo: se instancia y se escala con la altura del censo.

## 4. Proceso y lotes de trabajo

1. **Lote A — estructura clara y palmas** (1 sesión de construcción):
   *Adonidia merrillii*, *Roystonea regia*, *Plumeria obtusa*, *Gliricidia sepium*.
2. **Lote B — copas redondas / densas**:
   *Mangifera indica*, *Azadirachta indica*, *Plectrocarpa arborea*, *Guaiacum officinale*,
   *Ficus benjamina*.
3. **Lote C — arquitecturas especiales**:
   *Tabebuia rosea* (flor), *Terminalia catappa* (pisos), *Ceiba pentandra* (contrafuertes).

Por cada especie:

1. Escribir `models/species/<slug>.sculta` con el kit de macros.
2. `npx -y sculta-3d eval --strict --scene --out models/out/<slug>.glb --render models/previews/<slug>.png --size 640`.
3. Revisión visual de las 4 vistas (silueta reconocible a ~96 px, proporciones, color, base en
   `z = 0`) y ajuste de masas/ramas (1–2 iteraciones).
4. Registrar en `models/manifest.json`: `slug`, `name`, `H`, `W`, `tris`, `bytes`,
   `materials`, `parts`.

### Criterios de aceptación de cada modelo

- `sculta eval --strict --scene` sin errores (`WT=ok`, `NM=0`).
- Presupuesto v3 aprobada (~1.200–3.800 tris, GLB 40–120 KB); la simplificación queda como
  optimización posterior (orden: *Roystonea* → *Neem* → *Mango*), no como requisito.
- Preview 4 vistas generada y revisada; se distingue la especie por silueta y color en el
  tamaño de uso en el mapa.
- `species.json` contiene ese `slug` en `model` (ya está).

## 5. Después de los 12

- [x] Integrar instanciación 3D en el mapa: Barrio Abajo usa `sp → slug → GLB`; fuera del
  polígono, el inventario ciudad 2017 usará `generico_redondo.glb` (pendiente de activar la nube).
- **Plan aparte para las 69 especies restantes** (mayoría con 1–5 individuos): agrupar por
  apariencia y reutilizar plantillas:
  - *Ficus* spp. (microcarpa, aurea) comparten base con *F. benjamina*.
  - *Roystonea oleracea* reutiliza *R. regia*; otras palmas (Cocos, Washingtonia, Sabal,
    Dypsis, Wodyetia) salen de plantilla de palma con 2–3 variantes.
  - *Plumeria alba/rubra* comparten la base de *P. obtusa* (cambia color de flor).
  - *Citrus*, *Spondias*, *Terminalia buceras*, etc. usan la plantilla de copa redonda con
    ajuste de color/altura; arbustos y herbáceas usan plantillas bajas.
  - Solo se hacen modelos propios cuando la silueta se aleje de la plantilla.

## 6. Fuera de este plan

- Cambios de mapa/instanciación 3D (siguiente fase).
- Fichas de UI del catálogo y filtros por especie.
