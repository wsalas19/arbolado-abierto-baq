# Recursos técnicos evaluados

Fecha: 2026-12-27

> Nota de referencia, no una dependencia adoptada. Nada de lo aquí descrito está instalado ni se importa en el código.

## Hono — opción futura para el API Worker

- **Qué es:** framework web ligero y tipado para runtimes Web Standard (Cloudflare Workers / `workerd`). Ofrece enrutado, middleware y validación sin dependencias de Node (`node:*`), y se integra con Durable Objects, el plugin de Vite de Cloudflare y `@cloudflare/vitest-plugin`.
- **Estado actual:** **no adoptado** en la API v1. `worker/index.ts` usa un router nativo con `new URL(request.url)` y helpers propios (`worker/http.ts`: respuestas JSON, `problem+json`, cabeceras de seguridad, CORS/preflight). El bundle actual del Worker es de ~9 KiB.
- **Cuándo considerarlo:** si crecen las rutas, el middleware, la autenticación o la validación (p. ej. al implementar altas, moderación y administración de `docs/API_SPEC.md`), o si el equipo prefiere una convención de framework en lugar de despacho manual.
- **Por qué Hono y no Express o Effect en Workers:**
  - **Express** depende de `node:http` y de su modelo de middleware Node; no encaja con los isolates de `workerd`, el límite de 10 ms de CPU y los bindings de Cloudflare (D1, Durable Objects, ASSETS, R2, etc.).
  - **Effect** es un runtime funcional pesado para ~15 endpoints previstos; su peso y curva de aprendizaje no se justifican aquí.
  - **Hono** es nativo de `workerd`, pesa ~15–20 KiB, es tipado y funciona con Durable Objects y con el flujo de build de Vite.
- **Nota de migración:** sustituir el router de `worker/index.ts` y el despacho interno del Durable Object (`CensusStore.fetch` en `worker/census-store.ts`) por rutas Hono, conservando los handlers, la validación, el SQL del DO y las pruebas `fetch` existentes en Vitest.
