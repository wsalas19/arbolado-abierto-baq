# Privacidad y términos de uso — borrador de trabajo

> Documento de planificación, no reemplaza revisión legal. Antes de publicar hay que completar
> el responsable/contacto, confirmar el tratamiento de analítica de Cloudflare, definir las
> licencias de contenido y validar el texto con asesoría jurídica en Colombia.

## 1. Qué hace hoy la app (hechos técnicos para redactar)

- Es un sitio **estático** en Cloudflare Workers Static Assets: no hay login, formularios,
  cuentas ni base de datos de usuarios.
- No hay backend propio ni base de datos de usuarios. El censo se sirve como archivos JSON,
  GeoJSON y glTF estáticos.
- Se guardan preferencias del usuario en **`localStorage`** (`arbolado-abierto-baq:filtros:v1`)
  y en la URL (`capas`, `servicios`) para restaurar filtros y capas; no son datos personales.
- No hay cookies propias de publicidad ni de seguimiento.
- El mapa consulta recursos de terceros: teselas y estilos de **OpenFreeMap / OpenStreetMap**.
- El hosting es **Cloudflare**, que por operación puede registrar logs técnicos (IP, user-agent,
  fecha/hora, recurso solicitado) por seguridad y diagnóstico.
- La zona `wsalas.com` tiene inyección de **Cloudflare Web Analytics** (`/cdn-cgi/rum`): hoy
  genera un 404 en el Worker; hay que decidir si se desactiva o se deja y se declara. Cloudflare
  Web Analytics es cookieless, pero debe mencionarse como analítica de terceros si queda activa.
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
   - Directamente: ninguno (sin registro, formularios ni cuentas). Si se habilitan contacto o
     boletín, indicar cuáles y su finalidad.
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
   usuario las borre; datos de contacto solo mientras sean necesarios.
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

## 4. Pendientes antes de publicar las páginas legales

- Definir responsable/contacto y correo de privacidad.
- Decidir si se desactiva Cloudflare Web Analytics o se declara.
- Confirmar licencias del código, textos, modelos y datos (especialmente Barranquilla Verde).
- Revisión legal con profesional en protección de datos en Colombia.
