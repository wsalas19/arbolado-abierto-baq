# Privacidad y términos de uso — borrador de trabajo

> **Estado 2026-12-28 (fase 4):** `privacidad/index.html` y `terminos/index.html` están
> actualizados para: Worker + Durable Object SQLite para aportes/claves/contadores, altas por
> API key de invitación o formulario `/aportar/` (clave guardada solo en `sessionStorage` de la
> pestaña y enviada en `Authorization: Bearer`), token de recibo mostrado una vez y consulta de
> estado con `X-Receipt-Token`, contacto opcional cifrado (AES-256-GCM) con consentimiento,
> retención real sin borrado automático y supresión/rectificación manual a solicitud del
> titular, moderación (entran `pending`; aprobación manual o `auto_approve=true` solo con claves
> `trusted` + `moderation:write`), reglas de uso de la API y licencia CC BY 4.0 de aportes
> aceptados. **Pendiente de revisión legal antes de ampliar funciones:** completar identidad y
> canal privado del responsable, evaluar inscripción en el RNBD si aplica, confirmar licencias
> de datos de terceros y validar los textos con asesoría jurídica en Colombia; antes de fotos
> en R2, notificaciones por email, formulario anónimo/Turnstile, enlace de invitación de un solo
> uso o UI de administración habrá que actualizar de nuevo la política y los términos.
>
> Documento de planificación, no reemplaza revisión legal.

## 1. Qué hace hoy la app (hechos técnicos para redactar)

- **Arquitectura (2026-12-28):** las páginas y el censo base (`/censo/*`, API estática
  `/api/v1/*`) se sirven como **assets estáticos** en Cloudflare; una parte dinámica
  (`/api/v1/health`, `/api/v1/additions`, altas, moderación, exportación y claves) corre en un
  **Worker** con un **Durable Object SQLite** (`CensusStore`) que guarda aportes, claves API
  (solo hashes), eventos de auditoría, contadores e idempotencia. No hay login, cuentas de
  usuario ni formulario anónimo: las altas se aceptan por la API o por el formulario
  `/aportar/` con una clave de invitación, entran como `pending` y se publican tras su
  aprobación (manual o auto-aprobación controlada con claves `trusted` + `moderation:write`).
- El contacto del aportante (nombre y correo) es **opcional** y se cifra con AES-256-GCM antes
  de guardarse; los eventos de auditoría y las respuestas públicas nunca lo incluyen.
- Se guardan preferencias del usuario en **`localStorage`** (`arbolado-abierto-baq:filtros:v1` y
  `arbolado-abierto-baq:tema`) y en la URL (`capas`, `servicios`) para restaurar filtros, capas y
  tema; no son datos personales. El formulario `/aportar/` guarda la clave de invitación solo en
  **`sessionStorage`** de la pestaña si el usuario pulsa «Guardar en esta pestaña» (se borra con
  «Olvidar clave» o al cerrar la pestaña), nunca en `localStorage`, URL ni HTML; el token de
  recibo se muestra una vez y queda en memoria/campos del formulario para la consulta de estado.
- No hay cookies propias de publicidad ni de seguimiento.
- **Retención y supresión manual:** no hay borrado automático por tiempo. Los aportes y su
  contacto cifrado se conservan mientras el proyecto esté activo; rechazadas/retiradas pueden
  conservarse para auditoría/moderación. Ante una solicitud del titular, el responsable localiza
  el alta (por `submission_id` o correo con `include_contact=true`), elimina o anonimiza
  `contact_enc`/`payload_json`/`notes` en el DO con nota de auditoría y sin tocar el censo base
  publicado, y responde la solicitud.
- El mapa consulta recursos de terceros: teselas y estilos de **OpenFreeMap / OpenStreetMap**.
- El hosting es **Cloudflare**, que por operación puede registrar logs técnicos (IP, user-agent,
  fecha/hora, recurso solicitado) por seguridad y diagnóstico.
- **Cloudflare Web Analytics** (`/cdn-cgi/rum`): revisado el 2026-12-27, el HTML de producción
  no incluye el beacon y no hay analítica activa. Si se habilita, debe declararse en la política
  antes de su puesta en funcionamiento. El Worker responde sin cookies propias; Cloudflare añade
  cabeceras técnicas de red (`NEL`, `Report-To`) para reportes de error.
- No se publican datos personales de observadores de iNaturalist ni nombres de propietarios:
  solo datos de árboles (especie, ubicación, altura, estado, riesgo, barrio, emplazamiento).
- Contacto/correo institucional: **definir** (responsable del tratamiento).

## 2. Política de tratamiento de datos personales (estructura y borrador)

Marco colombiano sugerido: Ley 1581 de 2012, Decreto 1377 de 2013 (compilado en el Decreto
1074 de 2015) y lineamientos de la Superintendencia de Industria y Comercio (SIC). Si se
recolectan datos de niños/as o se hace analítica con identificadores, revisar reglas adicionales.

### Contenido mínimo

1. **Responsable**: nombre del proyecto/persona natural o jurídica, NIT/cédula si aplica,
   dirección, correo de privacidad y país.
2. **Datos que se tratan**:
   - Directamente: solo si el aportante usa una API key de invitación (API o `/aportar/`);
     contacto opcional (nombre/correo cifrados) con su consentimiento; no hay cuentas ni
     formulario anónimo. La clave de invitación se guarda solo en `sessionStorage` de la pestaña
     si el usuario lo decide.
   - Técnicos: logs de acceso de Cloudflare (IP, user-agent, hora, URL) por seguridad.
   - Preferencias locales: filtros/capas en `localStorage` y URL; no identifican a la persona.
   - Analítica: si Cloudflare Web Analytics queda activo, indicarlo.
3. **Finalidades**: operar y asegurar el sitio, recordar preferencias de visualización,
   responder solicitudes de contacto si existen, medir uso agregado (si hay analítica).
4. **Base legal / autorización**: uso legítimo para seguridad y funcionamiento; consentimiento
   cuando aplique (formularios, analítica no exenta, comunicaciones).
5. **Cookies y almacenamiento local**: no se usan cookies propias de publicidad; se usa
   `localStorage` para preferencias y eventualmente analítica de Cloudflare. Cómo borrarlas.
6. **Terceros y transferencias**: Cloudflare (hosting/CDN/analítica), OpenFreeMap/OpenStreetMap
   (teselas del mapa); enlaces a GitHub/iNaturalist/Barranquilla Verde. Indicar que algunos
   proveedores pueden estar fuera de Colombia y cómo se protegen.
7. **Retención**: logs de Cloudflare según su configuración; preferencias locales hasta que el
   usuario las borre; aportes y contacto mientras el proyecto esté activo, con supresión manual
   a solicitud del titular (procedimiento documentado en `docs/API_OPERATIONS.md`).
8. **Derechos del titular**: conocer, actualizar, rectificar, suprimir, revocar autorización,
   solicitar prueba, presentar queja ante la SIC; canal y tiempo de respuesta.
9. **Seguridad**: medidas técnicas y administrativas razonables; no se almacenan datos sensibles
   ni contraseñas.
10. **Menores, cambios y vigencia**: fecha de última actualización; cómo se notifican cambios.

### Borrador corto para el pie de página

> **Privacidad.** Arbolado Abierto BAQ es un sitio informativo y abierto. No creamos cuentas ni
> solicitamos datos personales para usar el visor. Guardamos tus preferencias de capas y filtros
> en tu navegador (`localStorage`) y, si compartes una URL, en sus parámetros. Para mostrar el
> mapa consultamos teselas de OpenFreeMap/OpenStreetMap y alojamos el sitio en Cloudflare, que
> puede registrar datos técnicos de acceso (como dirección IP y agente de usuario) por seguridad.
> No vendemos datos ni hacemos perfiles publicitarios. Puedes ejercer tus derechos de
> conocimiento, actualización, rectificación, supresión y revocación escribiendo a
> **[correo de contacto]**.

## 3. Términos y condiciones (estructura y borrador)

1. **Objeto y naturaleza**: herramienta informativa y de consulta ciudadana sobre el arbolado
   urbano de Barranquilla; proyecto en desarrollo; no es un servicio oficial de la Alcaldía ni
   de la EPA Barranquilla Verde.
2. **Uso permitido**: consultar, explorar, descargar y reutilizar los datos y contenidos con
   fines informativos, educativos, de investigación y periodísticos, citando la fuente; no
   realizar ataques, scraping abusivo, suplantación ni usos ilícitos.
3. **Contenido y licencias** (definir antes de publicar):
   - Código del repositorio: indicar licencia (p. ej. MIT).
   - Textos, diseño y modelos 3D propios (Sculta): indicar licencia (p. ej. CC BY 4.0) y autoría.
   - Datos del censo Barrio Abajo 2023: atribución a `genbiodiv/BarrioAbajoTrees_v4` /
     iNaturalist según la autorización existente; no relicenciar sin permiso.
   - Datos de Barranquilla Verde 2026: atribución a EPA Barranquilla Verde — Observatorio
     Ambiental; confirmar con la entidad las condiciones de reutilización.
   - Teselas de OpenFreeMap/OpenStreetMap y demás servicios de terceros: sujetos a sus propias
     licencias y disponibilidad.
4. **Exactitud y límites**: el censo tiene cobertura parcial, datos de fechas distintas
   (2023 y 2026), registros sin identificación taxonómica y valores de riesgo que son
   observaciones de campo. No usar la app como único insumo para decisiones de tala, poda,
   riesgo o seguridad; verificar con la autoridad competente.
5. **Disponibilidad y responsabilidad**: el sitio se ofrece “tal cual”, sin garantía de
   disponibilidad continua ni de ausencia de errores; no se responde por daños derivados del uso
   de la información, en los límites permitidos por la ley colombiana.
6. **Enlaces e integraciones**: no se controlan contenidos de sitios de terceros enlazados.
7. **Propiedad intelectual y marcas**: los logos y nombres del proyecto pertenecen a sus
   autores; los de terceros a sus titulares.
8. **Modificaciones**: los términos pueden actualizarse; rige la versión publicada con fecha.
9. **Ley aplicable y contacto**: legislación colombiana; correo de contacto y jurisdicción.

## 4. Estado de la revisión (27 de diciembre de 2026)

Revisión del texto publicado frente a la normativa colombiana vigente: Ley 1581 de 2012,
Decreto 1074 de 2015 (antes Decreto 1377 de 2013), Ley 23 de 1982 y Ley 1915 de 2018. El
proyecto de reforma a la Ley 1581 (Proyecto de Ley Estatutaria 282 de 2026) sigue en trámite y
no se aplica como norma vigente.

Aplicado en `privacidad/index.html` y `terminos/index.html`:

- Responsable del tratamiento identificado (William Salas) y canal de atención (GitHub Issues).
- Datos tratados, finalidades y base legal, cookies y almacenamiento local (incluido el tema).
- Terceros y transferencias internacionales (Cloudflare, OpenFreeMap/OpenStreetMap).
- Retención, derechos del titular, plazos de consultas (10 días hábiles, prórroga de 5) y
  reclamos (15 días hábiles, prórroga de 8), y queja ante la SIC solo tras agotar el trámite.
- Seguridad, menores de edad, vigencia y cambios.
- En los términos: naturaleza gratuita y no oficial, uso permitido, propiedad intelectual y
  licencias (obras propias, Barrio Abajo, Barranquilla Verde, OpenStreetMap/ODbL), límites de
  uso, responsabilidad sin renuncia de derechos irrenunciables, ley aplicable y jurisdicción.

Pendientes antes de considerar las páginas definitivas:

- Publicar domicilio, correo electrónico y teléfono del responsable (requisito del artículo
  2.2.2.25.3.1 del Decreto 1074 de 2015). Hoy el único canal es GitHub Issues.
- Definir e incluir las licencias del código, textos, ilustraciones, modelos 3D y datos propios;
  confirmar condiciones de reutilización con EPA Barranquilla Verde.
- Evaluar si se requiere inscripción en el RNBD (Registro Nacional de Bases de Datos) según el
  tamaño del proyecto.
- Revisión final con asesoría jurídica colombiana antes de publicar una versión definitiva y
  antes de habilitar formularios, cuentas, boletines o analítica con identificadores.
