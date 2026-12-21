// Worker de la app Cartera (Cloudflare Workers, plan gratuito).
// 1) /api/...  → repetidor de precios de EODHD (añade CORS y, si existe, la clave EODHD_TOKEN).
// 2) /sync     → guarda y lee tus datos (datos.json) en tu repositorio PRIVADO de GitHub.
// 3) /focus    → app Operación Batman: retos de hábitos con amigos (base de datos D1 enlazada como DB).
// 4) /reventa y /reventa/voz → app Spezial (D1 + Workers AI enlazado como AI para la voz).
// 5) /tareas   → app Tareas de casa: reparto diario en familia (misma base D1).
// Variables (Settings → Variables and Secrets): EODHD_TOKEN, SYNC_KEY, GITHUB_TOKEN, DATA_REPO (opcional).
export default {
  async fetch(request, env, ctx) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Key, X-Focus-Id, X-Focus-Token, X-Reventa-Key',
      'Access-Control-Max-Age': '86400',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url);
    const json = (o, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o),
      { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

    if (url.pathname === '/sync') {
      if (!env.SYNC_KEY || request.headers.get('X-Sync-Key') !== env.SYNC_KEY) return json({ error: 'unauthorized' }, 401);
      const api = `https://api.github.com/repos/${env.DATA_REPO || 'carlosmerinoclaret-sys/cartera-datos'}/contents/datos.json`;
      const gh = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, 'User-Agent': 'cartera-sync', Accept: 'application/vnd.github+json' };
      const current = async () => {
        const r = await fetch(api, { headers: gh });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('github ' + r.status);
        return r.json();
      };
      if (request.method === 'GET') {
        const f = await current();
        if (!f) return json({});
        return json(decodeURIComponent(escape(atob(f.content.replace(/\n/g, '')))));
      }
      if (request.method === 'PUT') {
        let data;
        try { data = JSON.parse(await request.text()); } catch { return json({ error: 'bad json' }, 400); }
        const text = JSON.stringify(data, null, 1);
        for (let i = 0; i < 2; i++) {
          const f = await current();
          const r = await fetch(api, { method: 'PUT', headers: gh, body: JSON.stringify({
            message: 'Actualización desde la app', content: btoa(unescape(encodeURIComponent(text))), ...(f ? { sha: f.sha } : {}) }) });
          if (r.ok) return json({ ok: true });
          if (r.status !== 409 && r.status !== 422) return json({ error: 'github ' + r.status }, 502);
        }
        return json({ error: 'conflict' }, 409);
      }
      return json({ error: 'method' }, 405);
    }

    if (url.pathname === '/reventa/voz') {
      // Voz de la app Spezial: audio (o texto) → acciones (venta, compra, publicar, precio). Usa Workers AI (enlace «AI»).
      try {
        if (request.method !== 'POST') return json({ error: 'Método no permitido' }, 405);
        if (!env.AI) return json({ error: 'Falta activar la IA (Workers AI) en el servidor' }, 500);
        const db = env.DB; if (!db) return json({ error: 'Falta la base de datos' }, 500);
        const clave = request.headers.get('X-Reventa-Key') || '';
        if (!/^[A-Za-z0-9]{24,64}$/.test(clave)) return json({ error: 'Clave no válida' }, 401);
        const k = await sha('reventa:' + clave);
        const existe = await db.prepare('SELECT ts FROM reventa WHERE k = ?').bind(k).first();
        if (!existe) return json({ error: 'Guarda algún par en la app antes de usar la voz' }, 401);
        await db.prepare('CREATE TABLE IF NOT EXISTS reventa_voz (k TEXT, dia TEXT, n INTEGER, PRIMARY KEY (k, dia))').run();
        const dia = new Date().toISOString().slice(0, 10);
        const uso = await db.prepare('SELECT n FROM reventa_voz WHERE k = ? AND dia = ?').bind(k, dia).first();
        if (uso && uso.n >= 150) return json({ error: 'Has llegado al límite de 150 mensajes de voz por hoy' }, 429);
        await db.prepare('INSERT INTO reventa_voz (k, dia, n) VALUES (?, ?, 1) ON CONFLICT(k, dia) DO UPDATE SET n = n + 1').bind(k, dia).run();
        const txt = await request.text();
        if (txt.length > 6_000_000) return json({ error: 'El audio es demasiado largo' }, 413);
        let b; try { b = JSON.parse(txt); } catch { return json({ error: 'Datos no válidos' }, 400); }
        let texto = String(b.texto || '').slice(0, 1500).trim();
        const t0 = Date.now();
        if (!texto && b.audio) texto = (await vozATexto(env.AI, String(b.audio))).trim();
        const tVoz = Date.now() - t0;
        if (!texto) return json({ error: 'No he entendido nada. Prueba otra vez, hablando cerca del móvil.' }, 422);
        const t1 = Date.now();
        const r = await textoAAcciones(env.AI, texto, b.contexto || {});
        return json({ texto, ...r, tiempos: { voz: tVoz, ia: Date.now() - t1 } });
      } catch (e) { return json({ error: 'No se pudo procesar: ' + String(e.message || e).slice(0, 160) }, 500); }
    }

    if (url.pathname === '/reventa') {
      // App de reventa: un documento por clave personal (se guarda el hash de la clave, no la clave).
      try {
        const db = env.DB; if (!db) return json({ error: 'Falta la base de datos' }, 500);
        await db.prepare('CREATE TABLE IF NOT EXISTS reventa (k TEXT PRIMARY KEY, data TEXT NOT NULL, ts INTEGER)').run();
        const clave = request.headers.get('X-Reventa-Key') || '';
        if (!/^[A-Za-z0-9]{24,64}$/.test(clave)) return json({ error: 'Clave no válida' }, 401);
        const k = await sha('reventa:' + clave);
        if (request.method === 'GET') {
          const f = await db.prepare('SELECT data, ts FROM reventa WHERE k = ?').bind(k).first();
          return json(f ? { data: JSON.parse(f.data), ts: f.ts } : { data: null });
        }
        if (request.method === 'PUT') {
          const txt = await request.text();
          if (txt.length > 1_500_000) return json({ error: 'Demasiados datos' }, 413);
          let d; try { d = JSON.parse(txt); } catch { return json({ error: 'Datos no válidos' }, 400); }
          if (!d || typeof d !== 'object' || !Array.isArray(d.prendas)) return json({ error: 'Datos no válidos' }, 400);
          const ts = Date.now();
          await db.prepare('INSERT OR REPLACE INTO reventa (k, data, ts) VALUES (?, ?, ?)').bind(k, JSON.stringify(d), ts).run();
          return json({ ok: true, ts });
        }
        return json({ error: 'Método no permitido' }, 405);
      } catch (e) { return json({ error: 'Error del servidor' }, 500); }
    }

    if (url.pathname === '/tareas' || url.pathname === '/tareas/vapid') {
      try { return await tareas(request, env, url, json, ctx); }
      catch (e) { return json({ error: e.status ? e.message : 'Error del servidor' }, e.status || 500); }
    }

    if (url.pathname === '/focus' || url.pathname.startsWith('/focus/')) {
      try { return await focus(request, env, url, json, ctx); }
      catch (e) { return json({ error: e.status ? e.message : 'Error del servidor' }, e.status || 500); }
    }

    if (request.method !== 'GET' || !url.pathname.startsWith('/api/')) {
      return new Response('Cartera: repetidor de datos activo.', { status: 200, headers: cors });
    }
    const target = new URL('https://eodhd.com' + url.pathname + url.search);
    if (!target.searchParams.get('api_token') && env.EODHD_TOKEN) target.searchParams.set('api_token', env.EODHD_TOKEN);
    const upstream = await fetch(target.toString(), { headers: { Accept: 'application/json' } });
    const headers = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set('Cache-Control', 'no-store');
    return new Response(upstream.body, { status: upstream.status, headers });
  },
  // Avisos programados de Tareas de casa (cron en UTC; se comprueba la hora de Madrid).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tareasCron(env).catch(() => {}));
  },
};

// ───────────────────────── Focus ─────────────────────────
// Retos de hábitos en grupo. Sin cuentas: cada reto tiene un código para unirse y
// cada miembro recibe un token secreto (guardado en su móvil) para marcar solo lo suyo.
// Cada hábito se marca con una foto hecha en el momento. Todo se guarda en una base de datos
// Cloudflare D1 enlazada al Worker con el nombre DB (gratis). Los avisos van por Web Push con
// claves que el propio Worker genera y guarda en la base la primera vez.
const HABITOS = [
  { id: 'gym', nombre: 'Gimnasio', emoji: '🏋️' },
  { id: 'estudio', nombre: 'Estudio', emoji: '📚' },
  { id: 'comida', nombre: 'Comida sana', emoji: '🥗' },
  { id: 'alcohol', nombre: '0 alcohol', emoji: '🚫' },
];
const COLORES = ['#c6ff3d', '#ff6b4a', '#4ad7ff', '#ffc93d', '#c08bff', '#ff5fa8', '#5cffb1', '#ff9f43', '#7d9bff', '#e8e8e8'];
const ferr = (status, message) => Object.assign(new Error(message), { status });
const hoyMadrid = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
const sumaDias = (f, n) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const esFecha = f => typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f) && !isNaN(new Date(f + 'T12:00:00Z'));
const texto = (v, max) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
const aleatorio = (n, abc) => { const a = crypto.getRandomValues(new Uint8Array(n)); return [...a].map(x => abc[x % abc.length]).join(''); };
const idOk = s => typeof s === 'string' && /^[a-z0-9]{4,16}$/.test(s);
// ---------- voz de la app Spezial (Workers AI) ----------
async function vozATexto(ai, b64) {
  b64 = b64.replace(/^data:[^,]*,/, '');
  // Solo el modelo «turbo» (el antiguo con lista de bytes es muy lento) y con tiempo máximo.
  const limite = new Promise((_, no) => setTimeout(() => no(new Error('pasar la voz a texto tardó demasiado')), 25000));
  const r = await Promise.race([ai.run('@cf/openai/whisper-large-v3-turbo', { audio: b64, language: 'es', task: 'transcribe', vad_filter: true }), limite]);
  return (r && r.text) || '';
}
const VOZ_COLORES = ['Light Blue', 'Navy', 'Negro', 'Gris', 'Blanco', 'Beige / crema', 'Marrón', 'Granate', 'Verde', 'Rosa', 'Rojo', 'Amarillo', 'Morado', 'Naranja', 'Multicolor'];
const VOZ_TALLAS = ['28', '29', '30', '31', '32', '33', '34', '35', '35 1/2', '36', '36 2/3', '37 1/3', '38', '38 2/3', '39 1/3', '40', '40 2/3', '41 1/3', '42', '42 2/3', '43 1/3', '44', '44 2/3', '45 1/3', '46', '46 2/3', '47 1/3', '48'];
function tallaVoz(v) {
  if (v == null || v === '') return null;
  const t = String(v).trim().replace(',', '.');
  if (VOZ_TALLAS.includes(t)) return t;
  const m = t.match(/^(\d+(?:\.\d+)?)(?:\s+(\d)\/(\d))?$/); if (!m) return null;
  const x = parseFloat(m[1]) + (m[2] ? m[2] / m[3] : 0);
  const val = s => { const [e, f] = s.split(' '); return parseFloat(e) + (f ? Number(f.split('/')[0]) / Number(f.split('/')[1]) : 0); };
  let mejor = null, d = 9;
  for (const s of VOZ_TALLAS) { const dd = Math.abs(val(s) - x); if (dd <= d + 1e-9) { d = dd; mejor = s; } }
  return d <= 0.5 ? mejor : null;
}
async function textoAAcciones(ai, texto, ctx) {
  const hoy = /^\d{4}-\d{2}-\d{2}$/.test(ctx.hoy || '') ? ctx.hoy : new Date().toISOString().slice(0, 10);
  const stock = (Array.isArray(ctx.stock) ? ctx.stock : []).slice(0, 80).map(p => ({ id: String(p.id || '').slice(0, 20), color: p.color || '', talla: p.talla || '', nombre: String(p.nombre || '').slice(0, 40), precio: p.precio ?? null, publicada: !!p.publicada }));
  const sistema = `Eres el asistente de una app para revender zapatillas Adidas Handball Spezial en Vinted. El usuario habla en español de España y te cuenta lo que ha hecho. Conviértelo en acciones.
Hoy es ${hoy}. «Ayer» es el día anterior.
Tipos de acción:
- "venta": ha vendido un par. precio = lo que le pagaron. gastos = gastos que pagó él (envío, caja), si los dice.
- "compra": ha comprado pares para revender. coste = lo que le costó CADA par. cantidad = número de pares iguales. Si dice varias tallas, una acción por talla.
- "publicar": ha subido un par a Vinted. precio = precio del anuncio.
- "precio": ha cambiado el precio de un par que ya está publicado.
Campos de cada acción: {"tipo","color","nombre","talla","precio","coste","gastos","cantidad","fecha","id"}.
- color: uno de ${JSON.stringify(VOZ_COLORES)}. «Azul clarito», «celeste» o «azul cielo» = "Light Blue"; «azul marino» o «azul oscuro» = "Navy"; «crema», «beige» o «arena» = "Beige / crema"; «burdeos», «granate» o «la de España» = "Granate". Si no lo dice, null.
- nombre: el nombre del color tal como lo diga si es un colorway concreto (por ejemplo «Grey Carbon», «Earth Strata», «España»), si no null.
- talla: una de ${JSON.stringify(VOZ_TALLAS)}. «Cuarenta y dos y dos tercios» = "42 2/3"; «cuarenta y tres y un tercio» = "43 1/3"; «treinta y cinco y medio» = "35 1/2". Si no lo dice, null.
- precio, coste y gastos: números en euros o null. cantidad: número entero, por defecto 1. fecha: AAAA-MM-DD (por defecto hoy).
- id: SOLO en venta, publicar o precio, el id del par del stock que coincida (mismo color y talla; si hay varios, el primero). Si no hay ninguno, null.
Stock actual (pares sin vender): ${JSON.stringify(stock)}
Responde SOLO con un JSON: {"acciones":[...],"respuesta":"frase corta en español que resume lo que vas a apuntar"}. Si lo que dice no tiene que ver con compras o ventas, devuelve "acciones": [] y en "respuesta" explica en una frase qué puede decir (por ejemplo: «He vendido unas Light Blue de la 42 por 75 euros»).`;
  const mensajes = [{ role: 'system', content: sistema }, { role: 'user', content: texto }];
  let crudo = '', ultimoError = '';
  let usado = '';
  const conLimite = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('tardó demasiado')), ms))]);
  for (const modelo of ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fast', '@cf/google/gemma-4-26b-a4b-it', '@cf/meta/llama-3.1-8b-instruct']) {
    try {
      const r = await conLimite(ai.run(modelo, { messages: mensajes, max_tokens: 500, temperature: 0.1 }), 12000);
      usado = modelo;
      crudo = typeof r?.response === 'string' ? r.response : r?.response ? JSON.stringify(r.response) : r?.choices?.[0]?.message?.content || '';
      if (crudo && crudo.includes('{')) break;
    } catch (e) { ultimoError = String(e.message || e); }
  }
  if (!crudo) throw new Error(ultimoError || 'la IA no respondió');
  let j; try { j = JSON.parse(crudo.slice(crudo.indexOf('{'), crudo.lastIndexOf('}') + 1)); } catch { throw new Error('la IA no devolvió datos válidos'); }
  const n = v => { const x = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v; return Number.isFinite(x) && x >= 0 && x < 100000 ? Math.round(x * 100) / 100 : null; };
  const ids = new Set(stock.map(p => p.id));
  const acciones = (Array.isArray(j.acciones) ? j.acciones : []).slice(0, 20).map(a => ({
    tipo: ['venta', 'compra', 'publicar', 'precio'].includes(a.tipo) ? a.tipo : null,
    color: VOZ_COLORES.includes(a.color) ? a.color : null,
    nombre: a.nombre ? String(a.nombre).slice(0, 40) : null,
    talla: tallaVoz(a.talla),
    precio: n(a.precio), coste: n(a.coste), gastos: n(a.gastos),
    cantidad: Math.min(20, Math.max(1, parseInt(a.cantidad, 10) || 1)),
    fecha: /^\d{4}-\d{2}-\d{2}$/.test(a.fecha || '') ? a.fecha : hoy,
    id: ids.has(String(a.id)) ? String(a.id) : null,
  })).filter(a => a.tipo);
  return { acciones, respuesta: String(j.respuesta || '').slice(0, 300), modelo: usado };
}

async function sha(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function vistaPublica(code, r) {
  const { tokens, subs, ...resto } = r;
  return { code, hoy: hoyMadrid(), ...resto };
}

// ── Web Push (RFC 8291 + VAPID, RFC 8292) con WebCrypto ──
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - s.length % 4) % 4); return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const une = (...as) => { const out = new Uint8Array(as.reduce((n, a) => n + a.length, 0)); let i = 0; for (const a of as) { out.set(a, i); i += a.length; } return out; };
const enc = s => new TextEncoder().encode(s);
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
async function cifrarPush(sub, payload) {
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const prkKey = await hmac(auth, shared);
  const ikm = await hmac(prkKey, une(enc('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, une(enc('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, une(enc('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, une(enc(payload), new Uint8Array([2]))));
  return une(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub, ct);
}
async function jwtVapid(endpoint, vapid) {
  const key = await crypto.subtle.importKey('jwk', vapid.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const h = b64u(enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const p = b64u(enc(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:focus@example.com' })));
  const firma = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc(h + '.' + p));
  return h + '.' + p + '.' + b64u(firma);
}
async function enviarPush(sub, payload, vapid) {
  const body = await cifrarPush(sub, payload);
  const r = await fetch(sub.endpoint, { method: 'POST', body, headers: {
    'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high',
    Authorization: `vapid t=${await jwtVapid(sub.endpoint, vapid)}, k=${vapid.publicKey}` } });
  return r.status;
}

let esquemaListo = false;
async function esquema(db) {
  if (esquemaListo) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS retos (code TEXT PRIMARY KEY, data TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS miembros (code TEXT, id TEXT, nombre TEXT, emoji TEXT, color TEXT, unido TEXT, token TEXT, PRIMARY KEY (code, id))'),
    db.prepare('CREATE TABLE IF NOT EXISTS marcas (code TEXT, id TEXT, fecha TEXT, habito TEXT, ts INTEGER, PRIMARY KEY (code, id, fecha, habito))'),
    db.prepare('CREATE TABLE IF NOT EXISTS fotos (code TEXT, id TEXT, fecha TEXT, habito TEXT, img TEXT, PRIMARY KEY (code, id, fecha, habito))'),
    db.prepare('CREATE TABLE IF NOT EXISTS subs (code TEXT, id TEXT, endpoint TEXT, p256dh TEXT, auth TEXT, ts INTEGER, PRIMARY KEY (code, endpoint))'),
    db.prepare('CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS pesos (code TEXT, id TEXT, fecha TEXT, kg REAL, PRIMARY KEY (code, id, fecha))'),
    db.prepare('CREATE TABLE IF NOT EXISTS prefs (code TEXT, id TEXT, peso_publico INTEGER DEFAULT 0, PRIMARY KEY (code, id))'),
    db.prepare('CREATE TABLE IF NOT EXISTS objetivos (code TEXT, id TEXT, kg REAL, PRIMARY KEY (code, id))'),
  ]);
  esquemaListo = true;
}

async function focus(request, env, url, json, ctx) {
  const db = env.DB;
  if (!db) throw ferr(500, 'Falta enlazar la base de datos (binding DB) al Worker.');
  await esquema(db);
  const q = (sql, ...a) => db.prepare(sql).bind(...a);

  // viewer: id del miembro que pide los datos (ya autorizado). Ve sus kilos exactos; de los demás,
  // solo cuánto han cambiado desde su primer peso, salvo que hayan elegido mostrar sus kilos.
  const leerReto = async (code, viewer = null) => {
    const fila = await q('SELECT data FROM retos WHERE code = ?', code).first();
    if (!fila) return null;
    const r = JSON.parse(fila.data);
    // Los hábitos son siempre los actuales (así un cambio de hábitos llega también a los retos ya creados).
    const maxDia = HABITOS.length + 1, metaVieja = Math.round(r.dias * ((r.habitos?.length || HABITOS.length) + 1) * 0.8 / 5) * 5;
    if (r.meta === metaVieja) r.meta = Math.round(r.dias * maxDia * 0.8 / 5) * 5;
    r.meta = Math.min(r.meta, r.dias * maxDia);
    r.habitos = HABITOS;
    const ms = (await q('SELECT id, nombre, emoji, color, unido, token FROM miembros WHERE code = ? ORDER BY rowid', code).all()).results;
    r.miembros = {}; r.tokens = {}; r.marcas = {}; r.fotos = {};
    for (const m of ms) { r.miembros[m.id] = { nombre: m.nombre, emoji: m.emoji, color: m.color, unido: m.unido }; r.tokens[m.id] = m.token; r.marcas[m.id] = {}; }
    const orden = HABITOS.map(h => h.id);
    const mk = (await q('SELECT id, fecha, habito, ts FROM marcas WHERE code = ?', code).all()).results;
    for (const m of mk) {
      if (!r.marcas[m.id] || !orden.includes(m.habito)) continue;
      (r.marcas[m.id][m.fecha] ||= []).push(m.habito);
      ((r.fotos[m.id] ||= {})[m.fecha] ||= {})[m.habito] = m.ts;
    }
    for (const id in r.marcas) for (const f in r.marcas[id]) r.marcas[id][f].sort((a, b) => orden.indexOf(a) - orden.indexOf(b));
    const publicos = new Set((await q('SELECT id FROM prefs WHERE code = ? AND peso_publico = 1', code).all()).results.map(x => x.id));
    const ps = (await q('SELECT id, fecha, kg FROM pesos WHERE code = ? ORDER BY fecha', code).all()).results;
    r.pesos = {}; r.pesoPublico = {};
    for (const id in r.miembros) r.pesoPublico[id] = publicos.has(id);
    const primero = {};
    for (const p of ps) {
      if (!r.miembros[p.id]) continue;
      primero[p.id] ??= p.kg;
      const exacto = p.id === viewer || publicos.has(p.id);
      (r.pesos[p.id] ||= []).push(exacto ? { f: p.fecha, kg: p.kg, d: Math.round((p.kg - primero[p.id]) * 10) / 10 } : { f: p.fecha, d: Math.round((p.kg - primero[p.id]) * 10) / 10 });
    }
    // Objetivo de peso: progreso = cuánto del camino (del primer peso al objetivo) se ha recorrido, de 0 a 1.
    const objs = (await q('SELECT id, kg FROM objetivos WHERE code = ?', code).all()).results;
    r.objetivos = {};
    for (const o of objs) {
      if (!r.miembros[o.id]) continue;
      const lista = ps.filter(p => p.id === o.id);
      let p = null;
      if (lista.length && Math.abs(o.kg - lista[0].kg) >= 0.1) {
        const ini = lista[0].kg, act = lista[lista.length - 1].kg;
        p = Math.max(0, Math.min(1, (act - ini) / (o.kg - ini)));
        p = Math.round(p * 1000) / 1000;
      } else if (lista.length) p = 1;
      const exacto = o.id === viewer || publicos.has(o.id);
      r.objetivos[o.id] = exacto ? { kg: o.kg, p, falta: lista.length ? Math.round((o.kg - lista[lista.length - 1].kg) * 10) / 10 : null } : { p };
    }
    return r;
  };
  const guardarDatos = (code, r) => q('UPDATE retos SET data = ? WHERE code = ?',
    JSON.stringify({ nombre: r.nombre, creado: r.creado, inicio: r.inicio, dias: r.dias, meta: r.meta, habitos: r.habitos, creador: r.creador }), code).run();

  // Claves de notificaciones: se crean solas la primera vez y se guardan en la base.
  const vapid = async () => {
    const f = await q("SELECT v FROM config WHERE k = 'vapid'").first();
    if (f) return JSON.parse(f.v);
    const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const v = { publicKey: b64u(await crypto.subtle.exportKey('raw', k.publicKey)), privateJwk: await crypto.subtle.exportKey('jwk', k.privateKey) };
    await q("INSERT OR IGNORE INTO config (k, v) VALUES ('vapid', ?)", JSON.stringify(v)).run();
    return JSON.parse((await q("SELECT v FROM config WHERE k = 'vapid'").first()).v); // por si otro la creó a la vez
  };
  // Avisa a todos los del reto menos al que ha marcado. Las suscripciones caducadas se borran.
  const avisar = (code, deId, titulo, cuerpo) => ctx?.waitUntil((async () => {
    try {
      const subs = (await q('SELECT endpoint, p256dh, auth FROM subs WHERE code = ? AND id != ?', code, deId).all()).results;
      if (!subs.length) return;
      const v = await vapid();
      const payload = JSON.stringify({ title: titulo, body: cuerpo, tag: code + deId, url: './' });
      await Promise.all(subs.map(async s => {
        try {
          const st = await enviarPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, v);
          if (st === 404 || st === 410) await q('DELETE FROM subs WHERE code = ? AND endpoint = ?', code, s.endpoint).run();
        } catch {}
      }));
    } catch {}
  })());

  const autorizar = async (r, id, token) => {
    if (!r) throw ferr(404, 'Ese reto no existe. Revisa el código.');
    if (!id || !r.tokens?.[id] || r.tokens[id] !== await sha(String(token || ''))) throw ferr(403, 'Este móvil no está identificado en el reto.');
  };
  const nuevoMiembro = async (code, r, body) => {
    const nombre = texto(body.nombre, 20);
    if (!nombre) throw ferr(400, 'Escribe tu nombre.');
    const ids = Object.keys(r.miembros || {});
    if (ids.length >= 20) throw ferr(400, 'El reto ya tiene 20 miembros.');
    if (ids.some(k => r.miembros[k].nombre.toLowerCase() === nombre.toLowerCase())) throw ferr(400, 'Ya hay alguien con ese nombre en el reto.');
    const id = aleatorio(8, 'abcdefghijkmnpqrstuvwxyz23456789');
    const token = aleatorio(32, 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789');
    await q('INSERT INTO miembros (code, id, nombre, emoji, color, unido, token) VALUES (?, ?, ?, ?, ?, ?, ?)',
      code, id, nombre, texto(body.emoji, 4) || '🔥', COLORES[ids.length % COLORES.length], hoyMadrid(), await sha(token)).run();
    return { id, token, nombre };
  };
  const fechaValida = (r, f) => {
    if (!esFecha(f)) throw ferr(400, 'Fecha no válida');
    const hoy = hoyMadrid(), fin = sumaDias(r.inicio, r.dias - 1);
    if (f < r.inicio || f > fin) throw ferr(400, 'Ese día no es parte del reto.');
    if (f > hoy) throw ferr(400, 'No puedes marcar días que aún no han llegado.');
    if (f < sumaDias(hoy, -1)) throw ferr(400, 'Solo puedes marcar hoy y ayer.');
  };
  const borrarMiembro = (code, id) => db.batch(['miembros', 'marcas', 'fotos', 'subs', 'pesos', 'prefs', 'objetivos'].map(t => q(`DELETE FROM ${t} WHERE code = ? AND id = ?`, code, id)));

  const ruta = url.pathname.replace(/\/+$/, '');
  if (request.method === 'GET' && ruta === '/focus') {
    const code = texto(url.searchParams.get('c'), 12).toUpperCase();
    const r = await leerReto(code);
    if (!r) throw ferr(404, 'Ese reto no existe. Revisa el código.');
    const vid = request.headers.get('X-Focus-Id');
    if (vid && r.tokens[vid] && r.tokens[vid] === await sha(request.headers.get('X-Focus-Token') || '')) return json(vistaPublica(code, await leerReto(code, vid)));
    return json(vistaPublica(code, r));
  }
  if (request.method === 'GET' && ruta === '/focus/vapid') return json({ publicKey: (await vapid()).publicKey });
  if (request.method === 'GET' && ruta === '/focus/foto') {
    const code = texto(url.searchParams.get('c'), 12).toUpperCase(), id = url.searchParams.get('m') || '';
    const f = url.searchParams.get('f') || '', h = url.searchParams.get('h') || '';
    if (!/^[A-Z0-9]{4,12}$/.test(code) || !idOk(id) || !esFecha(f) || !HABITOS.some(x => x.id === h)) throw ferr(400, 'Foto no válida');
    const fila = await q('SELECT img FROM fotos WHERE code = ? AND id = ? AND fecha = ? AND habito = ?', code, id, f, h).first();
    if (!fila) throw ferr(404, 'Foto no encontrada');
    const bytes = Uint8Array.from(atob(fila.img), c => c.charCodeAt(0));
    return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'Access-Control-Allow-Origin': '*' } });
  }
  if (request.method !== 'POST') throw ferr(405, 'Método no permitido');
  let body;
  try { body = JSON.parse(await request.text()); } catch { throw ferr(400, 'Petición no válida'); }
  if (!body || typeof body !== 'object') throw ferr(400, 'Petición no válida');
  const code = texto(body.code, 12).toUpperCase();

  if (ruta === '/focus/crear') {
    const inicio = esFecha(body.inicio) ? body.inicio : hoyMadrid();
    const dias = Math.min(60, Math.max(3, parseInt(body.dias) || 21));
    let c;
    for (let i = 0; i < 10; i++) { c = aleatorio(6, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'); if (!(await q('SELECT 1 FROM retos WHERE code = ?', c).first())) break; }
    const r = { nombre: texto(body.reto, 40) || 'Operación Batman', creado: hoyMadrid(), inicio, dias,
      meta: Math.min(dias * (HABITOS.length + 1), Math.max(10, parseInt(body.meta) || Math.round(dias * (HABITOS.length + 1) * 0.8 / 5) * 5)), habitos: HABITOS, miembros: {} };
    await q('INSERT INTO retos (code, data) VALUES (?, ?)', c, '{}').run();
    const yo = await nuevoMiembro(c, r, body);
    r.creador = yo.id;
    await guardarDatos(c, r);
    return json({ code: c, id: yo.id, token: yo.token, reto: vistaPublica(c, await leerReto(c)) });
  }
  if (ruta === '/focus/unirse') {
    const r = await leerReto(code);
    if (!r) throw ferr(404, 'Ese reto no existe. Revisa el código.');
    const yo = await nuevoMiembro(code, r, body);
    avisar(code, yo.id, 'Operación Batman', `${yo.nombre} se ha unido al reto 💪`);
    return json({ code, id: yo.id, token: yo.token, reto: vistaPublica(code, await leerReto(code)) });
  }
  if (ruta === '/focus/cumplir') {
    // Marca un hábito con su foto (JPEG en base64, ya reducida en el móvil).
    const h = String(body.habito || '');
    if (!HABITOS.some(x => x.id === h)) throw ferr(400, 'Hábito no válido');
    const img = String(body.foto || '').replace(/^data:image\/\w+;base64,/, '');
    if (img.length < 2000) throw ferr(400, 'Falta la foto.');
    if (img.length > 1_500_000) throw ferr(400, 'La foto es demasiado grande.');
    if (!/^[A-Za-z0-9+/=]+$/.test(img) || !img.startsWith('/9j/')) throw ferr(400, 'La foto debe ser un JPEG.');
    const r0 = await leerReto(code);
    await autorizar(r0, body.id, body.token);
    fechaValida(r0, body.fecha);
    await db.batch([
      q('INSERT OR REPLACE INTO fotos (code, id, fecha, habito, img) VALUES (?, ?, ?, ?, ?)', code, body.id, body.fecha, h, img),
      q('INSERT OR REPLACE INTO marcas (code, id, fecha, habito, ts) VALUES (?, ?, ?, ?, ?)', code, body.id, body.fecha, h, Date.now()),
    ]);
    const r = await leerReto(code, body.id);
    const n = (r.marcas[body.id]?.[body.fecha] || []).length, total = r.habitos.length, nombre = r.miembros[body.id].nombre;
    const hb = HABITOS.find(x => x.id === h);
    if (body.fecha === hoyMadrid()) avisar(code, body.id, n === total ? `🔥 ${nombre}: ¡día perfecto!` : `${hb.emoji} ${nombre}`,
      n === total ? `Ha cumplido los ${total} hábitos de hoy. +1 casilla extra.` : `Ha cumplido ${hb.nombre} (${n}/${total} hoy). ¿Y tú?`);
    return json({ ok: true, reto: vistaPublica(code, r) });
  }
  if (ruta === '/focus/desmarcar') {
    const r0 = await leerReto(code);
    await autorizar(r0, body.id, body.token);
    fechaValida(r0, body.fecha);
    await db.batch(['marcas', 'fotos'].map(t => q(`DELETE FROM ${t} WHERE code = ? AND id = ? AND fecha = ? AND habito = ?`, code, body.id, body.fecha, String(body.habito || ''))));
    return json({ ok: true, reto: vistaPublica(code, await leerReto(code, body.id)) });
  }
  if (ruta === '/focus/avisos') {
    // Guarda (o quita) la suscripción de avisos de este móvil. Máximo 3 dispositivos por persona.
    const r = await leerReto(code);
    await autorizar(r, body.id, body.token);
    const s = body.sub;
    const valida = s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.keys?.p256dh && s.keys?.auth;
    if (s?.endpoint) await q('DELETE FROM subs WHERE code = ? AND endpoint = ?', code, String(s.endpoint)).run();
    if (body.activar && valida) {
      await q('INSERT INTO subs (code, id, endpoint, p256dh, auth, ts) VALUES (?, ?, ?, ?, ?, ?)', code, body.id, s.endpoint, String(s.keys.p256dh), String(s.keys.auth), Date.now()).run();
      await q('DELETE FROM subs WHERE code = ? AND id = ? AND endpoint NOT IN (SELECT endpoint FROM subs WHERE code = ? AND id = ? ORDER BY ts DESC LIMIT 3)', code, body.id, code, body.id).run();
    }
    return json({ ok: true });
  }
  if (ruta === '/focus/probar-aviso') {
    const r = await leerReto(code);
    await autorizar(r, body.id, body.token);
    const lista = (await q('SELECT endpoint, p256dh, auth FROM subs WHERE code = ? AND id = ?', code, body.id).all()).results;
    if (!lista.length) throw ferr(400, 'Este móvil no tiene los avisos activados.');
    const v = await vapid();
    const st = await Promise.all(lista.map(s => enviarPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
      JSON.stringify({ title: 'Operación Batman', body: '✅ Los avisos funcionan. ¡A tope!', url: './' }), v).catch(() => 0)));
    return json({ ok: st.some(x => x >= 200 && x < 300), estados: st });
  }
  if (ruta === '/focus/peso') {
    // Apunta (o borra, con kg vacío) el peso de un día. Se puede apuntar desde 60 días antes del reto hasta hoy.
    const r = await leerReto(code);
    await autorizar(r, body.id, body.token);
    if (!esFecha(body.fecha)) throw ferr(400, 'Fecha no válida');
    if (body.fecha > hoyMadrid()) throw ferr(400, 'No puedes apuntar un peso de un día que aún no ha llegado.');
    if (body.fecha < sumaDias(r.inicio, -60)) throw ferr(400, 'Esa fecha es demasiado antigua para este reto.');
    if (body.kg === null || body.kg === '') await q('DELETE FROM pesos WHERE code = ? AND id = ? AND fecha = ?', code, body.id, body.fecha).run();
    else {
      const kg = Math.round(parseFloat(String(body.kg).replace(',', '.')) * 10) / 10;
      if (!(kg >= 30 && kg <= 300)) throw ferr(400, 'Escribe un peso entre 30 y 300 kg.');
      await q('INSERT OR REPLACE INTO pesos (code, id, fecha, kg) VALUES (?, ?, ?, ?)', code, body.id, body.fecha, kg).run();
    }
    return json({ ok: true, reto: vistaPublica(code, await leerReto(code, body.id)) });
  }
  if (ruta === '/focus/objetivo') {
    const r = await leerReto(code);
    await autorizar(r, body.id, body.token);
    if (body.kg === null || body.kg === '') await q('DELETE FROM objetivos WHERE code = ? AND id = ?', code, body.id).run();
    else {
      const kg = Math.round(parseFloat(String(body.kg).replace(',', '.')) * 10) / 10;
      if (!(kg >= 30 && kg <= 300)) throw ferr(400, 'Escribe un objetivo entre 30 y 300 kg.');
      await q('INSERT OR REPLACE INTO objetivos (code, id, kg) VALUES (?, ?, ?)', code, body.id, kg).run();
    }
    return json({ ok: true, reto: vistaPublica(code, await leerReto(code, body.id)) });
  }
  if (ruta === '/focus/peso-visible') {
    const r = await leerReto(code);
    await autorizar(r, body.id, body.token);
    await q('INSERT OR REPLACE INTO prefs (code, id, peso_publico) VALUES (?, ?, ?)', code, body.id, body.publico ? 1 : 0).run();
    return json({ ok: true, reto: vistaPublica(code, await leerReto(code, body.id)) });
  }
  if (ruta === '/focus/ajustes') {
    const r = await leerReto(code);
    await autorizar(r, body.id, body.token);
    if (body.id !== r.creador) throw ferr(403, 'Solo quien creó el reto puede cambiarlo.');
    if (body.reto) r.nombre = texto(body.reto, 40) || r.nombre;
    if (esFecha(body.inicio)) r.inicio = body.inicio;
    if (body.dias) r.dias = Math.min(60, Math.max(3, parseInt(body.dias) || r.dias));
    if (body.meta) r.meta = Math.min(r.dias * (HABITOS.length + 1), Math.max(10, parseInt(body.meta) || r.meta));
    await guardarDatos(code, r);
    if (body.expulsar && body.expulsar !== r.creador && r.miembros[body.expulsar]) await borrarMiembro(code, body.expulsar);
    return json({ ok: true, reto: vistaPublica(code, await leerReto(code, body.id)) });
  }
  if (ruta === '/focus/salir') {
    const r = await leerReto(code);
    await autorizar(r, body.id, body.token);
    if (body.id === r.creador) throw ferr(400, 'Quien creó el reto no puede salir de él.');
    await borrarMiembro(code, body.id);
    return json({ ok: true });
  }
  throw ferr(404, 'Ruta no encontrada');
}


// ───────────────────────── Tareas de casa ─────────────────────────
// Cada casa tiene un código; se guarda qué tareas están hechas cada día y cuántas
// veces se ha vuelto a sortear un día (el reparto en sí lo calcula la app).
const TAREAS_IDS = ['perros-m', 'perros-t', 'lavadora', 'destender', 'basura', 'banos', 'barrer'];
const TAREAS_PERSONAS = ['claudia', 'carlos', 'cris', 'mama', 'papa'];
const TAREAS_NOMBRES = { claudia: 'Claudia', carlos: 'Carlos', cris: 'Cris', mama: 'Mamá', papa: 'Papá' };
const TAREAS_TEXTO = { 'perros-m': 'sacar a los perros por la mañana', 'perros-t': 'sacar a los perros por la tarde', lavadora: 'poner la lavadora y tender',
  destender: 'destender', basura: 'bajar la basura', banos: 'limpiar los baños', barrer: 'barrer y fregar', compra: 'hacer la compra' };
// Último día que se puede elegir en Comidas: el domingo de la semana que viene.
const finComidas = hoy => sumaDias(hoy, 13 - (new Date(hoy + 'T12:00:00Z').getUTCDay() + 6) % 7);
async function vapidClaves(db) {
  const f = await db.prepare("SELECT v FROM config WHERE k = 'vapid'").first();
  if (f) return JSON.parse(f.v);
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const v = { publicKey: b64u(await crypto.subtle.exportKey('raw', k.publicKey)), privateJwk: await crypto.subtle.exportKey('jwk', k.privateKey) };
  await db.prepare("INSERT OR IGNORE INTO config (k, v) VALUES ('vapid', ?)").bind(JSON.stringify(v)).run();
  return JSON.parse((await db.prepare("SELECT v FROM config WHERE k = 'vapid'").first()).v);
}
async function tareas(request, env, url, json, ctx) {
  const db = env.DB;
  if (!db) throw ferr(500, 'Falta enlazar la base de datos (binding DB) al Worker.');
  await tareasEsquema(db);
  const casaOk = c => /^[A-Za-z0-9]{6,32}$/.test(c || '');
  const desde = sumaDias(hoyMadrid(), -30);
  const leer = async casa => {
    const out = { done: {}, reroll: {} };
    const h = (await db.prepare('SELECT fecha, tarea FROM tareas_hechas WHERE casa = ? AND fecha >= ?').bind(casa, desde).all()).results;
    for (const r of h) (out.done[r.fecha] ||= {})[r.tarea] = true;
    const s = (await db.prepare('SELECT fecha, n FROM tareas_sorteo WHERE casa = ? AND fecha >= ?').bind(casa, desde).all()).results;
    for (const r of s) out.reroll[r.fecha] = r.n;
    out.asig = {};
    const a = (await db.prepare('SELECT fecha, tarea, persona FROM tareas_asig WHERE casa = ? AND fecha >= ?').bind(casa, desde).all()).results;
    for (const r of a) (out.asig[r.fecha] ||= {})[r.tarea] = r.persona;
    out.cambios = (await db.prepare("SELECT id, de, para, f1, t1, f2, t2 FROM tareas_cambios WHERE casa = ? AND estado = 'pendiente' ORDER BY creado").bind(casa).all()).results;
    // Reparto ya fijado de hoy y de días pasados: la app lo usa tal cual aunque cambien las reglas.
    out.plan = {};
    const pl = (await db.prepare('SELECT fecha, tarea, persona FROM tareas_plan WHERE casa = ? AND fecha >= ? AND fecha <= ?').bind(casa, desde, hoyMadrid()).all()).results;
    for (const r of pl) (out.plan[r.fecha] ||= {})[r.tarea] = r.persona;
    out.pagas = await tareasPagas(db, casa);
    // Comidas elegidas (con quién y si ya se han comprado) y platos propios de la casa, para no reescribir sus ingredientes.
    const cs = (await db.prepare('SELECT fecha, turno, plato, ingredientes, persona, comprada FROM tareas_comidas WHERE casa = ? AND fecha >= ? ORDER BY fecha, turno').bind(casa, desde).all()).results;
    out.comidas = cs.map(r => ({ ...r, ingredientes: JSON.parse(r.ingredientes) }));
    const ps = (await db.prepare('SELECT plato, ingredientes FROM tareas_comidas WHERE casa = ? ORDER BY creado DESC LIMIT 300').bind(casa).all()).results;
    const vistos = new Map();
    for (const r of ps) if (!vistos.has(r.plato.toLowerCase())) vistos.set(r.plato.toLowerCase(), { plato: r.plato, ingredientes: JSON.parse(r.ingredientes) });
    out.platos = [...vistos.values()];
    return out;
  };
  const avisar = (casa, menos, cuerpo, soloEndpoint = null) => {
    const t = tareasPush(db, casa, soloEndpoint ? { endpoint: soloEndpoint } : { menos }, cuerpo);
    ctx?.waitUntil(t);
    return t;
  };
  if (request.method === 'GET' && url.pathname === '/tareas/vapid') return json({ publicKey: (await vapidClaves(db)).publicKey });
  if (request.method === 'GET') {
    const casa = url.searchParams.get('c');
    if (!casaOk(casa)) throw ferr(400, 'Código de casa no válido');
    return json(await leer(casa));
  }
  if (request.method !== 'POST') throw ferr(405, 'Método no permitido');
  let b;
  try { b = JSON.parse(await request.text()); } catch { throw ferr(400, 'Petición no válida'); }
  if (!b || !casaOk(b.c)) throw ferr(400, 'Petición no válida');
  const persona = p => { if (!TAREAS_PERSONAS.includes(p)) throw ferr(400, 'Persona no válida'); return p; };
  const tarea = t => { if (!TAREAS_IDS.includes(t)) throw ferr(400, 'Tarea no válida'); return t; };
  const fecha = f => { if (!esFecha(f)) throw ferr(400, 'Fecha no válida'); return f; };
  if (b.accion === 'avisos') {
    const sub = b.sub || {};
    if (typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint)) throw ferr(400, 'Suscripción no válida');
    if (b.activar) {
      if (!sub.keys?.p256dh || !sub.keys?.auth) throw ferr(400, 'Suscripción no válida');
      await db.prepare('INSERT INTO tareas_subs (casa, persona, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?) ON CONFLICT (casa, endpoint) DO UPDATE SET persona = excluded.persona, p256dh = excluded.p256dh, auth = excluded.auth')
        .bind(b.c, persona(b.persona), sub.endpoint, String(sub.keys.p256dh), String(sub.keys.auth)).run();
    } else await db.prepare('DELETE FROM tareas_subs WHERE casa = ? AND endpoint = ?').bind(b.c, sub.endpoint).run();
    return json({ ok: true });
  }
  if (b.accion === 'probar') {
    const n = await avisar(b.c, '', 'Así te llegarán los avisos cuando alguien termine su tarea.', String(b.endpoint || ''));
    return json({ ok: n > 0 });
  }
  if (b.accion === 'plan') {
    const dias = b.dias && typeof b.dias === 'object' ? Object.entries(b.dias).slice(0, 21) : [];
    const ops = [];
    const hoy = hoyMadrid();
    for (const [f, m] of dias) {
      fecha(f);
      if (f < hoy) continue; // el pasado no se toca
      if (f === hoy) {
        // hoy se fija con el primer reparto que llega
        const ya = await db.prepare('SELECT 1 FROM tareas_plan WHERE casa = ? AND fecha = ? LIMIT 1').bind(b.c, f).first();
        if (ya) continue;
      } else ops.push(db.prepare('DELETE FROM tareas_plan WHERE casa = ? AND fecha = ?').bind(b.c, f));
      for (const [t, p] of Object.entries(m || {})) ops.push(db.prepare('INSERT OR IGNORE INTO tareas_plan (casa, fecha, tarea, persona) VALUES (?, ?, ?, ?)').bind(b.c, f, tarea(t), persona(p)));
    }
    if (ops.length) await db.batch(ops);
    return json({ ok: true });
  }
  if (b.accion === 'pagar') {
    fecha(b.semana); persona(b.persona);
    if (!TAREAS_PADRES.includes(b.quien)) throw ferr(403, 'La paga la marcan mamá o papá');
    if (b.pagada) await db.prepare('INSERT OR REPLACE INTO tareas_pagas (casa, semana, persona, pagada) VALUES (?, ?, ?, ?)').bind(b.c, b.semana, b.persona, new Date().toISOString()).run();
    else await db.prepare('DELETE FROM tareas_pagas WHERE casa = ? AND semana = ? AND persona = ?').bind(b.c, b.semana, b.persona).run();
    return json(await leer(b.c));
  }
  if (b.accion === 'proponer') {
    const de = persona(b.de), para = persona(b.para);
    if (de === para) throw ferr(400, 'Elige a otra persona');
    const id = aleatorio(10, 'abcdefghijkmnpqrstuvwxyz23456789');
    await db.prepare("INSERT INTO tareas_cambios (casa, id, de, para, f1, t1, f2, t2, estado, creado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)")
      .bind(b.c, id, de, para, fecha(b.f1), tarea(b.t1), fecha(b.f2), tarea(b.t2), new Date().toISOString()).run();
    ctx?.waitUntil(tareasPush(db, b.c, { solo: para }, `${TAREAS_NOMBRES[de]} te propone un cambio: tú haces ${TAREAS_TEXTO[b.t1]} (${diaTexto(b.f1)}) y ${TAREAS_NOMBRES[de]} hace ${TAREAS_TEXTO[b.t2]} (${diaTexto(b.f2)}). Entra para aceptarlo o rechazarlo.`));
    return json(await leer(b.c));
  }
  if (b.accion === 'responder' || b.accion === 'cancelar') {
    const cm = await db.prepare("SELECT * FROM tareas_cambios WHERE casa = ? AND id = ? AND estado = 'pendiente'").bind(b.c, String(b.id || '')).first();
    if (!cm) throw ferr(404, 'Ese cambio ya no está pendiente');
    if (b.accion === 'responder' && b.aceptar) {
      const up = 'INSERT INTO tareas_asig (casa, fecha, tarea, persona) VALUES (?, ?, ?, ?) ON CONFLICT (casa, fecha, tarea) DO UPDATE SET persona = excluded.persona';
      await db.batch([
        db.prepare(up).bind(b.c, cm.f1, cm.t1, cm.para),
        db.prepare(up).bind(b.c, cm.f2, cm.t2, cm.de),
        db.prepare("UPDATE tareas_cambios SET estado = 'aceptado' WHERE casa = ? AND id = ?").bind(b.c, cm.id),
      ]);
      ctx?.waitUntil(tareasPush(db, b.c, { solo: cm.de }, `${TAREAS_NOMBRES[cm.para]} ha aceptado el cambio: ahora tú haces ${TAREAS_TEXTO[cm.t2]} (${diaTexto(cm.f2)}).`));
    } else {
      await db.prepare('UPDATE tareas_cambios SET estado = ? WHERE casa = ? AND id = ?').bind(b.accion === 'cancelar' ? 'cancelado' : 'rechazado', b.c, cm.id).run();
      if (b.accion !== 'cancelar') ctx?.waitUntil(tareasPush(db, b.c, { solo: cm.de }, `${TAREAS_NOMBRES[cm.para]} ha rechazado el cambio de ${TAREAS_TEXTO[cm.t1]}.`));
    }
    return json(await leer(b.c));
  }
  // Comidas: se eligen cualquier día, desde hoy hasta el final de la semana que viene. El primero que elige un hueco se lo queda.
  if (b.accion === 'comida') {
    const f = fecha(b.fecha), hoy = hoyMadrid(), quien = persona(b.quien);
    if (!['comida', 'cena'].includes(b.turno)) throw ferr(400, 'Petición no válida');
    if (f < hoy || f > finComidas(hoy)) throw ferr(403, 'Solo se eligen comidas desde hoy hasta la semana que viene');
    const plato = typeof b.plato === 'string' ? b.plato.trim().slice(0, 60) : '';
    if (!plato || !Array.isArray(b.ingredientes)) throw ferr(400, 'Falta el plato');
    const ing = b.ingredientes.filter(x => typeof x === 'string').map(x => x.trim().slice(0, 80)).filter(Boolean).slice(0, 40);
    const r = await db.prepare('INSERT OR IGNORE INTO tareas_comidas (casa, fecha, turno, plato, ingredientes, persona, creado) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(b.c, f, b.turno, plato, JSON.stringify(ing), quien, new Date().toISOString()).run();
    if (!r.meta?.changes) {
      const ya = await db.prepare('SELECT plato, persona FROM tareas_comidas WHERE casa = ? AND fecha = ? AND turno = ?').bind(b.c, f, b.turno).first();
      throw ferr(409, `Ese hueco ya está elegido: ${ya.plato} (${TAREAS_NOMBRES[ya.persona]})`);
    }
    return json(await leer(b.c));
  }
  // Compra de Papá: se marcan los huecos que salían en su lista; lo que se elija después vuelve a salir como pendiente.
  if (b.accion === 'compra') {
    const hoy = hoyMadrid();
    if (b.quien !== 'papa') throw ferr(403, 'La compra la marca Papá');
    if (b.fecha !== hoy) throw ferr(403, 'La compra solo se marca en el día de hoy');
    const huecos = (Array.isArray(b.huecos) ? b.huecos : []).slice(0, 40).map(h => String(h).split('|')).filter(([f, t]) => esFecha(f) && ['comida', 'cena'].includes(t));
    if (!huecos.length) throw ferr(400, 'Petición no válida');
    const rs = await db.batch(huecos.map(([f, t]) => b.hecho
      ? db.prepare('UPDATE tareas_comidas SET comprada = ? WHERE casa = ? AND fecha = ? AND turno = ? AND comprada IS NULL').bind(hoy, b.c, f, t)
      : db.prepare('UPDATE tareas_comidas SET comprada = NULL WHERE casa = ? AND fecha = ? AND turno = ? AND comprada = ?').bind(b.c, f, t, hoy)));
    if (b.hecho && rs.some(r => r.meta?.changes)) avisar(b.c, 'papa', `${TAREAS_NOMBRES.papa} ha terminado: ${TAREAS_TEXTO.compra} ✅`);
    return json(await leer(b.c));
  }
  if (!esFecha(b.fecha)) throw ferr(400, 'Petición no válida');
  if (b.accion === 'marcar') {
    if (!TAREAS_IDS.includes(b.tarea)) throw ferr(400, 'Tarea no válida');
    if (!tareasSeMarca(b.fecha)) throw ferr(403, 'Esa tarea ya no se puede marcar: solo se marcan las de esta semana de paga (las del viernes, hasta el sábado a las 12:00).');
    if (b.hecho) {
      const r = await db.prepare('INSERT OR IGNORE INTO tareas_hechas (casa, fecha, tarea) VALUES (?, ?, ?)').bind(b.c, b.fecha, b.tarea).run();
      if (r.meta?.changes && TAREAS_PERSONAS.includes(b.quien) && b.fecha >= sumaDias(hoyMadrid(), -1))
        avisar(b.c, b.quien, `${TAREAS_NOMBRES[b.quien]} ha terminado: ${TAREAS_TEXTO[b.tarea]} ✅`);
    }
    else await db.prepare('DELETE FROM tareas_hechas WHERE casa = ? AND fecha = ? AND tarea = ?').bind(b.c, b.fecha, b.tarea).run();
  } else if (b.accion === 'sortear') {
    await db.batch([
      db.prepare('INSERT INTO tareas_sorteo (casa, fecha, n) VALUES (?, ?, 1) ON CONFLICT (casa, fecha) DO UPDATE SET n = n + 1').bind(b.c, b.fecha),
      db.prepare('DELETE FROM tareas_hechas WHERE casa = ? AND fecha = ?').bind(b.c, b.fecha),
      db.prepare('DELETE FROM tareas_asig WHERE casa = ? AND fecha = ?').bind(b.c, b.fecha),
      db.prepare("UPDATE tareas_cambios SET estado = 'anulado' WHERE casa = ? AND estado = 'pendiente' AND (f1 = ? OR f2 = ?)").bind(b.c, b.fecha, b.fecha),
    ]);
  } else throw ferr(400, 'Acción no válida');
  return json(await leer(b.c));
}

const TAREAS_PAGA = ['carlos', 'cris'];
const TAREAS_PADRES = ['mama', 'papa'];
const TAREAS_AVISO_PAGA = '2026-12-25'; // primer viernes con aviso de paga
const TAREAS_EUROS = { carlos: 20, cris: 15 };
const euros = n => (Math.round(n * 100) / 100).toLocaleString('es-ES', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }) + ' €';
const TAREAS_UMBRAL = 0.75;
const TAREAS_INICIO = '2026-12-03'; // la app empezó a usarse este día
let tareasEsquemaListo = false;
async function tareasEsquema(db) {
  if (tareasEsquemaListo) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_hechas (casa TEXT, fecha TEXT, tarea TEXT, PRIMARY KEY (casa, fecha, tarea))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_sorteo (casa TEXT, fecha TEXT, n INTEGER, PRIMARY KEY (casa, fecha))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_asig (casa TEXT, fecha TEXT, tarea TEXT, persona TEXT, PRIMARY KEY (casa, fecha, tarea))'),
    db.prepare('CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_plan (casa TEXT, fecha TEXT, tarea TEXT, persona TEXT, PRIMARY KEY (casa, fecha, tarea))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_subs (casa TEXT, persona TEXT, endpoint TEXT, p256dh TEXT, auth TEXT, PRIMARY KEY (casa, endpoint))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_cambios (casa TEXT, id TEXT, de TEXT, para TEXT, f1 TEXT, t1 TEXT, f2 TEXT, t2 TEXT, estado TEXT, creado TEXT, PRIMARY KEY (casa, id))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_pagas (casa TEXT, semana TEXT, persona TEXT, pagada TEXT, PRIMARY KEY (casa, semana, persona))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tareas_comidas (casa TEXT, fecha TEXT, turno TEXT, plato TEXT, ingredientes TEXT, persona TEXT, creado TEXT, comprada TEXT, PRIMARY KEY (casa, fecha, turno))'),
  ]);
  tareasEsquemaListo = true;
}
const diaTexto = f => {
  const hoy = hoyMadrid();
  if (f === hoy) return 'hoy';
  if (f === sumaDias(hoy, 1)) return 'mañana';
  return new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(f + 'T12:00:00Z'));
};
const listaTexto = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' y ' + a[a.length - 1];

// filtro: { menos: persona } | { solo: persona } | { endpoint }
async function tareasPush(db, casa, filtro, cuerpo, extra = {}) {
  try {
    let st;
    if (filtro.endpoint) st = db.prepare('SELECT endpoint, p256dh, auth FROM tareas_subs WHERE casa = ? AND endpoint = ?').bind(casa, filtro.endpoint);
    else if (filtro.solo) st = db.prepare('SELECT endpoint, p256dh, auth FROM tareas_subs WHERE casa = ? AND persona = ?').bind(casa, filtro.solo);
    else st = db.prepare('SELECT endpoint, p256dh, auth FROM tareas_subs WHERE casa = ? AND persona != ?').bind(casa, filtro.menos || '');
    const subs = (await st.all()).results;
    if (!subs.length) return 0;
    const v = await vapidClaves(db);
    const payload = JSON.stringify({ title: 'Tareas de casa', body: cuerpo, tag: 'tareas-' + Date.now() + Math.random(), url: './', ...extra });
    let ok = 0;
    await Promise.all(subs.map(async s => {
      try {
        const r = await enviarPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, v);
        if (r >= 200 && r < 300) ok++;
        if (r === 404 || r === 410) await db.prepare('DELETE FROM tareas_subs WHERE casa = ? AND endpoint = ?').bind(casa, s.endpoint).run();
      } catch {}
    }));
    return ok;
  } catch { return 0; }
}

// Semana de la paga: de sábado a viernes, y se paga ese viernes. Hasta el 20 de diciembre de 2026 iba de lunes a domingo;
// la del cambio es corta (lunes 21 a viernes 25) para no contar ningún día dos veces.
function semanaPaga(f) {
  const dow = new Date(f + 'T12:00:00Z').getUTCDay();
  if (f < '2026-12-21') { const l = sumaDias(f, -((dow + 6) % 7)); return [l, sumaDias(l, 6)]; }
  if (f <= '2026-12-25') return ['2026-12-21', '2026-12-25'];
  const s = sumaDias(f, -((dow + 1) % 7));
  return [s, sumaDias(s, 6)];
}
// Cuentas de la semana de la paga de cada persona: asignadas, hechas y perdidas (días ya pasados sin hacer).
async function tareasSemana(db, casa, hoy, dia = hoy) {
  const [ini, fin] = semanaPaga(dia);
  const plan = (await db.prepare('SELECT fecha, tarea, persona FROM tareas_plan WHERE casa = ? AND fecha BETWEEN ? AND ?').bind(casa, ini, fin).all()).results;
  const asig = (await db.prepare('SELECT fecha, tarea, persona FROM tareas_asig WHERE casa = ? AND fecha BETWEEN ? AND ?').bind(casa, ini, fin).all()).results;
  const hechas = new Set((await db.prepare('SELECT fecha, tarea FROM tareas_hechas WHERE casa = ? AND fecha BETWEEN ? AND ?').bind(casa, ini, fin).all()).results.map(r => r.fecha + '|' + r.tarea));
  const ov = new Map(asig.map(r => [r.fecha + '|' + r.tarea, r.persona]));
  const st = {}, hoyPend = {};
  for (const r of plan) {
    if (r.fecha < TAREAS_INICIO) continue;
    const k = r.fecha + '|' + r.tarea, p = ov.get(k) || r.persona;
    const x = st[p] ||= { total: 0, hechas: 0, perdidas: 0 };
    x.total++;
    if (hechas.has(k)) x.hechas++;
    else if (r.fecha < hoy && !tareasSeMarca(r.fecha)) x.perdidas++;
    else if (r.fecha === hoy) (hoyPend[p] ||= []).push(r.tarea);
  }
  return { st, hoyPend };
}
// Paga: del 75 % para arriba, entera; por debajo, el porcentaje de tareas hechas.
const pagaPct = x => !x.total || x.hechas >= Math.ceil(x.total * TAREAS_UMBRAL) ? 100 : Math.round(x.hechas / x.total * 100);
const pagaEuros = (p, x) => TAREAS_EUROS[p] * (!x.total || x.hechas >= Math.ceil(x.total * TAREAS_UMBRAL) ? 1 : x.hechas / x.total);
function pagaTexto(p, x) {
  const necesita = Math.ceil(x.total * TAREAS_UMBRAL);
  const faltan = necesita - x.hechas, total = euros(TAREAS_EUROS[p]);
  if (faltan <= 0) return `La paga entera de esta semana (${total}) ya está asegurada.`;
  if (x.total - x.perdidas < necesita) return `Ya no llegas a la paga entera: como mucho cobrarás ${euros(TAREAS_EUROS[p] * (x.total - x.perdidas) / x.total)} de ${total}.`;
  return `Ahora cobrarías ${euros(pagaEuros(p, x))} de ${total}; para la entera te faltan ${faltan} tarea${faltan === 1 ? '' : 's'}.`;
}

// Aviso de la paga para mamá y papá: el viernes a las 20:00 dice si está pagada la semana que acaba ese día;
// si queda algo sin pagar, se repite cada día hasta que uno de los dos lo marque (en la app o en el propio aviso).
async function avisoPaga(db, casa, hoy) {
  if (hoy < TAREAS_AVISO_PAGA) return;
  const viernes = new Date(hoy + 'T12:00:00Z').getUTCDay() === 5;
  const tocan = (await tareasPagas(db, casa)).filter(r => r.fin <= hoy);
  const deben = tocan.filter(r => !r.pagada && r.euros > 0);
  if (!deben.length) {
    const ult = tocan.filter(r => r.semana === tocan[0].semana);
    if (viernes && ult.length) {
      const t = ult.some(r => r.euros > 0) ? 'La paga de esta semana ya está pagada ✅' : 'Esta semana no hay paga: ni Carlos ni Cris han hecho tareas.';
      await Promise.all(TAREAS_PADRES.map(p => tareasPush(db, casa, { solo: p }, t, { url: './#pagas' })));
    }
    return;
  }
  const quien = TAREAS_PAGA.filter(p => deben.some(r => r.persona === p));
  const partes = quien.map(p => {
    const rs = deben.filter(r => r.persona === p), total = euros(rs.reduce((a, r) => a + r.euros, 0));
    return rs.length > 1 ? `${TAREAS_NOMBRES[p]} ${total} (${rs.length} semanas)`
      : `${TAREAS_NOMBRES[p]} ${total}${rs[0].euros < TAREAS_EUROS[p] ? ` de ${euros(TAREAS_EUROS[p])}` : ' (paga entera)'}`;
  });
  await Promise.all(TAREAS_PADRES.map(p => tareasPush(db, casa, { solo: p }, `Paga sin pagar: ${listaTexto(partes)}. Márcala cuando la deis.`, {
    url: './#pagas',
    actions: quien.map(q => ({ action: q, title: `${TAREAS_NOMBRES[q]}: pagada` })),
    pagar: { c: casa, quien: p, semanas: Object.fromEntries(quien.map(q => [q, deben.filter(r => r.persona === q).map(r => r.semana)])) },
  })));
}

// Domingos a las 20:00, a todos: que elijan las comidas de la semana que empieza, si queda algún hueco.
async function avisoComidas(db, casa, hoy) {
  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM tareas_comidas WHERE casa = ? AND fecha BETWEEN ? AND ?').bind(casa, sumaDias(hoy, 1), sumaDias(hoy, 7)).first();
  if (n >= 14) return;
  const libres = 14 - n;
  await tareasPush(db, casa, { menos: '' }, `¿Qué queréis comer la semana que viene? ${libres === 1 ? 'Queda 1 hueco libre' : `Quedan ${libres} huecos libres`} en Comidas: elige antes de que te lo quiten.`, { url: './#comidas' });
}

async function tareasCron(env) {
  const db = env.DB;
  if (!db) return;
  await tareasEsquema(db);
  const ahora = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  const [hh, mm] = ahora.split(':').map(Number);
  const hoy = hoyMadrid();
  // El resumen sale el sábado: lo del viernes aún se puede marcar hasta las 12:00.
  const recordatorio = hh === 20 && mm < 30, resumen = recordatorio && new Date(hoy + 'T12:00:00Z').getUTCDay() === 6;
  if (!recordatorio) return;
  const casas = (await db.prepare('SELECT DISTINCT casa FROM tareas_subs').all()).results.map(r => r.casa);
  for (const casa of casas) {
    const { st, hoyPend } = await tareasSemana(db, casa, hoy);
    if (recordatorio) {
      const compra = await db.prepare("SELECT 1 FROM tareas_comidas WHERE casa = ? AND fecha >= ? AND comprada IS NULL AND ingredientes != '[]' LIMIT 1").bind(casa, hoy).first();
      if (compra) (hoyPend.papa ||= []).push('compra');
      for (const [p, ts] of Object.entries(hoyPend)) {
        let txt = `Te falta hacer hoy: ${listaTexto(ts.map(t => TAREAS_TEXTO[t]))}.`;
        if (TAREAS_PAGA.includes(p) && st[p]) {
          // Entre semana aún se puede marcar después; el aviso de que se pierde solo vale el último día.
          const x = { ...st[p], perdidas: st[p].perdidas + (hoy === semanaPaga(hoy)[1] ? ts.length : 0) };
          const necesita = Math.ceil(x.total * TAREAS_UMBRAL);
          txt += x.total - x.perdidas < necesita && st[p].total - st[p].perdidas >= necesita
            ? ` Si no la haces, ya no llegas a la paga entera: como mucho cobrarías ${euros(TAREAS_EUROS[p] * (x.total - x.perdidas) / x.total)} de ${euros(TAREAS_EUROS[p])}.`
            : ' ' + pagaTexto(p, st[p]);
        }
        await tareasPush(db, casa, { solo: p }, txt);
      }
      await avisoPaga(db, casa, hoy);
      if (new Date(hoy + 'T12:00:00Z').getUTCDay() === 0) await avisoComidas(db, casa, hoy);
    }
    if (resumen) {
      const { st: cerrada } = await tareasSemana(db, casa, hoy, sumaDias(hoy, -1));
      const partes = Object.entries(cerrada).map(([p, x]) => {
        const pct = x.total ? Math.round(x.hechas / x.total * 100) : 100;
        const paga = TAREAS_PAGA.includes(p) ? (pagaPct(x) === 100 ? ` ✅ paga entera (${euros(TAREAS_EUROS[p])})` : ` 💸 ${euros(pagaEuros(p, x))} de ${euros(TAREAS_EUROS[p])}`) : '';
        return `${TAREAS_NOMBRES[p]} ${pct} %${paga}`;
      });
      if (partes.length) await tareasPush(db, casa, { menos: '' }, 'Resumen de la semana: ' + partes.join(' · '));
    }
  }
}

// Se marca (o desmarca) lo de hoy y los días anteriores de la semana de la paga; lo del viernes, hasta el sábado a las 12:00 de Madrid.
function tareasSeMarca(f) {
  const hoy = hoyMadrid();
  if (f <= hoy && f >= semanaPaga(hoy)[0]) return true;
  if (f !== sumaDias(hoy, -1)) return false;
  const hh = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  return hh < 12;
}
// Historial de pagas: una fila por semana (de sábado a viernes) y persona con paga, desde que empezó la app.
async function tareasPagas(db, casa) {
  const hoy = hoyMadrid();
  const pagadas = new Map((await db.prepare('SELECT semana, persona, pagada FROM tareas_pagas WHERE casa = ?').bind(casa).all()).results.map(r => [r.semana + '|' + r.persona, r.pagada]));
  const out = [];
  for (let dia = hoy, n = 0; dia >= TAREAS_INICIO && n < 12; n++) {
    const [l, fin] = semanaPaga(dia);
    const { st } = await tareasSemana(db, casa, hoy, dia);
    dia = sumaDias(l, -1);
    for (const p of TAREAS_PAGA) {
      const x = st[p] || { total: 0, hechas: 0 };
      out.push({ semana: l, fin, persona: p, total: x.total, hechas: x.hechas, euros: Math.round(pagaEuros(p, x) * 100) / 100,
        enCurso: n === 0, pagada: pagadas.get(l + '|' + p) || null });
    }
  }
  return out;
}
