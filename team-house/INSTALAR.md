# Team House (`/team-house/`)

Versión de las tareas de casa para otras familias. Cada una la configura con unas preguntas: quién vive en casa y su edad, mascotas, tareas y paga.
No comparte nada con «Tareas de casa» (`/tareas/`): tiene su propio Worker y su propia base de datos.

## Poner en marcha el servidor (una sola vez)

1. Cloudflare → **Storage & Databases → D1** → crea una base de datos llamada `team-house`.
2. **Workers & Pages → Create Worker**, con el nombre `team-house`. Pega `team-house/worker.js` y pulsa **Deploy**.
   La dirección tiene que ser `https://team-house.carlosmerinoclaret.workers.dev` (es la que usa `app.js`).
3. En el Worker, **Settings → Bindings → D1**: nombre `DB`, base de datos `team-house`. Las tablas se crean solas.
4. **Settings → Triggers → Cron**: `* 18,19 * * *`. Son los avisos de las 20:00 en España, en verano y en invierno.

La página se publica sola con GitHub Pages al fusionar en `main`. Después de cambiar `worker.js` hay que volver a pegarlo en Cloudflare.

## Qué se guarda

De cada persona, solo el nombre que escriban, la edad, los días que no puede y su paga. Si la casa usa las comidas, también los platos elegidos y quién los eligió, durante 90 días. No hay correos ni contraseñas: se entra con un código personal.
Quien organiza la casa puede borrarla con todos sus datos desde **Casa → Borrar la casa**. Al quitar a una persona se borran su nombre, su edad, su código y sus pagas.
