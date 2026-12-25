# Prompt para el logo de Arbolado Abierto BAQ

Objetivo del logo: comunicar que **Arbolado Abierto BAQ** es un mapa y catálogo abierto del
arbolado urbano de Barrio Abajo, Barranquilla: datos públicos del censo (1.256 árboles, 81
especies), modelos 3D hechos con Sculta, servicios ecosistémicos (frutal, sombra, nativa,
perenne/caducifolio, polinizadores) y ciencia ciudadana inspirada en iNaturalist. Debe sentirse
**cívico, científico, abierto, esperanzador y caribeño**, no corporativo ni infantil.

Paleta actual del proyecto:

- Verde principal: `#2F6B4A`
- Verde secundario: `#3E8A5D`
- Blanco: `#FFFFFF` (trazo y gráficos sobre el verde)
- Fondo papel cálido opcional: `#F5F0E6`

## Prompt principal (inglés, recomendado para Google Gemini / Imagen)

```text
Design a modern minimalist flat vector logo icon for "Arbolado Abierto BAQ", an open urban tree atlas and 3D map of the Barrio Abajo neighborhood in Barranquilla, Colombia. The project makes street-tree data public and easy to explore: a census of 1,256 trees and 81 Caribbean species, interactive 3D tree models, ecosystem services such as fruit, shade, native species and pollination, and open data for citizens and researchers.

Symbol concept: a single bold geometric icon that combines a stylized tropical tree canopy with a map pin or a simplified map contour/block. The crown can subtly double as a map marker, an open circle, or stacked local tree canopies. Keep it abstract and iconic, not a literal scene.

Style: clean contemporary civic-tech identity, flat vector shapes, solid fills, confident simple geometry, rounded stroke caps and joins with consistent stroke weight, balanced positive and negative space, strong silhouette, friendly but trustworthy and scientific. Primary deep green background #2F6B4A, graphic strokes and shapes in pure white #FFFFFF; optionally one small accent in brighter green #3E8A5D. Centered square app-icon composition with generous padding, designed as an app icon and favicon that stays readable at 16x16, 32x32 and 48x48 pixels.

Deliverable: one square 1024x1024 icon, green background, white mark, no text, no letters, no words, no gradients, no shadows, no 3D effects, no photorealism, no clutter. Also generate a second simple variant with a transparent background and the mark in solid deep green #2F6B4A. Avoid thin hairlines, too many leaves, detailed skylines, globes, hands holding plants, generic eco leaves, and busy textures.
```

## Prompt alternativo (español)

```text
Diseña un logotipo vectorial plano, moderno y minimalista para "Arbolado Abierto BAQ", un atlas abierto de árboles urbanos y mapa 3D del barrio Barrio Abajo en Barranquilla, Colombia. El proyecto hace públicos y fáciles de explorar los datos del arbolado: censo de 1.256 árboles y 81 especies del Caribe, modelos 3D interactivos, servicios ecosistémicos (frutal, sombra, nativa, perenne/caducifolio, polinización) y datos abiertos para ciudadanos e investigadores.

Concepto: un solo ícono geométrico fuerte que combine una copa de árbol tropical estilizada con un marcador de mapa o una trama/contorno de mapa simplificado. La copa puede sugerir un pin de ubicación, un círculo abierto o copas de árboles superpuestas. Abstracto e icónico, sin escenas literales.

Estilo: identidad cívico-tecnológica contemporánea, formas vectoriales planas, rellenos sólidos, geometría simple y segura, trazos con extremos y uniones redondeadas y grosor consistente, buen equilibrio entre positivo y negativo, silueta fuerte, cercano pero confiable y científico. Fondo verde profundo #2F6B4A, trazos y gráficos en blanco puro #FFFFFF; opcionalmente un pequeño acento en verde más claro #3E8A5D. Composición cuadrada centrada con margen generoso, pensada como ícono de app y favicon legible a 16x16, 32x32 y 48x48 píxeles.

Entrega: un ícono cuadrado de 1024x1024, fondo verde, marca blanca, sin texto, sin letras, sin palabras, sin degradados, sin sombras, sin efectos 3D, sin fotorrealismo y sin desorden. Genera también una segunda variante simple con fondo transparente y la marca en verde profundo #2F6B4A. Evita líneas demasiado finas, demasiadas hojas, cielos detallados, globos terráqueos, manos sosteniendo plantas, hojas ecológicas genéricas y texturas recargadas.
```

## Criterios para elegir el resultado

- Debe leerse a **16×16 px**: una sola silueta clara, sin detalles finos.
- Contraste alto verde `#2F6B4A` / blanco; evitar tonos marrones o azules dominantes.
- Cuadrado con margen interior (~15–20 %) para que el favicon no se corte.
- Sin texto ni letras dentro del ícono (el nombre va en la barra superior de la app).
- Evitar clichés: hoja con mano, globo, “árbol dentro de un bombillo”, degradados.
- Variantes deseables para la app: icono cuadrado verde con marca blanca (favicon), versión
  transparente verde, y versión monocromática blanca para fondos oscuros.

## Después de generar el logo

1. Exportar el ícono a 512×512 y 32×32 PNG con fondo transparente.
2. Crear `public/favicon.svg` (o PNG) y usarlo en `<link rel="icon">` de `index.html`.
3. Opcional: reemplazar la marca textual de la barra superior por el ícono + “Arbolado Abierto
   BAQ”, manteniendo el verde actual `#2F6B4A`.
