// Service worker de Tareas de casa: la app abre aunque no haya conexión; los datos siempre van a la red.
const CACHE = 'tareas-v16';
const ASSETS = ['./', './index.html', './manifest.json', './icon-180.png', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('tareas-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request, {cache: 'no-store'}).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});

// Avisos: cuando alguien de casa termina su tarea.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = {body: e.data && e.data.text()}; }
  e.waitUntil(self.registration.showNotification(d.title || 'Tareas de casa', {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.tag, actions: d.actions || [], data: {url: d.url || './', pagar: d.pagar}
  }));
});
const SERVER = 'https://cartera.carlosmerinoclaret.workers.dev';
// Botón «pagada» del aviso de la paga (Android; en iPhone los avisos no tienen botones y se abre «Pagas»).
async function marcarPagada(p, persona) {
  const aviso = body => self.registration.showNotification('Tareas de casa', {body, icon: 'icon-192.png', badge: 'icon-192.png', data: {url: './#pagas'}});
  try {
    for (const semana of p.semanas[persona]) {
      const r = await fetch(SERVER + '/tareas', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({c: p.c, accion: 'pagar', semana, persona, pagada: true, quien: p.quien})});
      if (!r.ok) throw 0;
    }
    await aviso('Paga marcada como pagada ✅');
  } catch { await aviso('No se ha podido marcar la paga. Toca aquí para marcarla en la app.'); }
}
async function abrir(url) {
  const list = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
  const c = list.find(c => c.url.includes('/tareas/'));
  if (!c) return self.clients.openWindow(url);
  await c.focus();
  if (url.includes('#')) await c.navigate(url).catch(() => {});
}
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const {url, pagar} = e.notification.data || {};
  e.waitUntil(e.action && pagar?.semanas?.[e.action] ? marcarPagada(pagar, e.action) : abrir(url || './'));
});
