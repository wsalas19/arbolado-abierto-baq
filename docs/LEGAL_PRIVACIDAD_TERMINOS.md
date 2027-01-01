# Privacidad y términos: estado legal

Referencia operativa, no reemplaza asesoría jurídica. Las páginas públicas son
`privacidad/index.html` y `terminos/index.html` (última actualización: 2027-01-01).

## Estado actual

- **Alcance publicado (2027-01-01):** el sitio no tiene cuentas ni formulario anónimo. Los
  aportes se reciben por la API o por `/aportar/` con clave de invitación, entran como `pending`
  y se publican tras moderación (manual o `auto_approve=true` solo con claves `trusted` +
  `moderation:write`). Las claves se pueden obtener canjeando una invitación de un solo uso
  (enlace `/aportar/#invitacion=…` o código); el token de invitación se guarda solo como hash y
  el enlace se elimina de la dirección del navegador. Contacto opcional (nombre/correo) cifrado
  con AES-256-GCM y consentimiento explícito. Los paneles privados `/login/`, `/review/` y
  `/admin/` usan clave de API y roles (`reviewer`/`admin`), con la cookie de sesión
  `aabq_session` (HttpOnly, Secure, SameSite=Strict, 12 h); el contacto opcional solo se muestra
  en `/review/` a claves con `submissions:contact` y el acceso queda auditado. Sin analítica ni
  cookies propias de seguimiento. Canal de atención publicado: `william@wsalas.com` (GitHub
  Issues como alternativa).
- **Almacenamiento local:** preferencias del visor en `localStorage` (`arbolado-abierto-baq:tema`
  y `arbolado-abierto-baq:filtros:v1`) y en la URL (`capas`, `servicios`), no identificatorias.
  La clave de invitación de `/aportar/` se guarda solo en `sessionStorage` de la pestaña si el
  usuario pulsa «Guardar en esta pestaña» o al canjear un enlace o código, y se borra con
  «Olvidar clave» o al cerrar la pestaña; el token de recibo se muestra una vez y queda en
  memoria/campos para consultar el estado. Al canjear una invitación, la clave recién emitida se
  muestra una sola vez en un diálogo (se puede revelar y copiar mientras está abierto) y puede
  copiarse automáticamente al portapapeles del sistema. En los paneles, la sesión se apoya en la
  cookie `aabq_session` (no accesible desde JavaScript) y la clave de API nunca se guarda en el
  navegador; el hash `#invitacion=` se elimina de la URL tras canjear o cerrar el diálogo.
- **Retención:** no hay borrado automático. Aportes y contacto cifrado se conservan mientras el
  proyecto esté activo; rechazadas/retiradas pueden conservarse para auditoría y moderación.
- **Supresión y rectificación manual:** a solicitud del titular se localiza el aporte, se elimina
  o anonimiza `contact_enc`/`payload_json`/`notes` en el Durable Object con constancia de
  auditoría y se responde; ver el procedimiento en [`API_OPERATIONS.md`](API_OPERATIONS.md).
- **Términos:** uso informativo y gratuito, no oficial de la Alcaldía ni de la EPA Barranquilla
  Verde; datos con cobertura parcial y fechas distintas (2023 y 2026); aportes ciudadanos
  aceptados bajo CC BY 4.0; atribución a las fuentes del censo (Barrio Abajo 2023 /
  iNaturalist y EPA Barranquilla Verde 2026); OpenFreeMap/OpenStreetMap sujetos a ODbL.

## Infraestructura y datos

- **Cloudflare** (Workers + Static Assets + Durable Object SQLite `CensusStore`) aloja el sitio
  y puede registrar logs técnicos de acceso (IP, user-agent, hora, URL) por seguridad. No hay
  D1, R2, cuentas, base de datos de usuarios ni analítica activa.
- El DO guarda aportes, claves API (solo hashes/HMAC), invitaciones (solo hash del token y
  metadatos: etiqueta, rol, vencimientos, uso y clave asociada), sesiones de panel (solo hash
  SHA-256 del token con vencimiento de 12 h), tokens de recibo (hash), eventos de auditoría,
  lotes de exportación y contadores; las IPs no se persisten en claro.
- El mapa consulta teselas y estilos de **OpenFreeMap / OpenStreetMap** desde el navegador.
- No se publican datos personales de observadores de iNaturalist ni de propietarios.

## Pendientes antes de una versión definitiva

- Publicar domicilio y teléfono del responsable del tratamiento (el correo
  `william@wsalas.com` ya está publicado en las páginas legales; GitHub Issues sigue como canal
  alternativo).
- Evaluar si aplica inscripción en el **RNBD** (Registro Nacional de Bases de Datos) según el
  tamaño del proyecto.
- Confirmar con la EPA Barranquilla Verde las condiciones de reutilización de sus datos y
  definir/confirmar licencias del código, textos, ilustraciones, modelos 3D y datos propios.
- Revisión final con asesoría jurídica colombiana (Ley 1581 de 2012, Decreto 1074 de 2015, Ley
  23 de 1982 y Ley 1915 de 2018) y nueva actualización de privacidad/términos antes de habilitar
  fotos en R2, notificaciones por email, formulario anónimo/Turnstile, UI de administración o
  analítica con identificadores.
