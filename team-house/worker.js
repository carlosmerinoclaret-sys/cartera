// Worker de «Team House» (Cloudflare Workers, plan gratuito).
// Es independiente del worker de Cartera: tiene su propia base de datos D1 (enlace «DB»).
// La app de «Tareas de casa» (/tareas) no usa nada de aquí.
//
// Cada casa se guarda como un documento (personas, tareas, paga) más el reparto día a día.
// No hay cuentas: cada persona entra con un código personal (cabecera X-Codigo).
// Quien «organiza» la casa la configura, confirma tareas y marca la paga.
// Cron recomendado para los avisos: «* 18,19 * * *» (cubre las 20:00-20:59 de Madrid todo el año).

const NOMBRE = 'Team House';
const MAX_CASAS_DIA = 200;     // tope de casas nuevas al día, por si alguien abusa del enlace
const CASAS_POR_CRON = 4;      // el plan gratuito limita las peticiones por ejecución
const SEMANAS_PAGA = 5;        // semanas anteriores que se siguen mostrando
const HUECO_AVISOS = 12;       // móviles con avisos por casa
const DIAS_COMIDAS = 90;       // lo que se guardan las comidas ya pasadas

export default {
  async fetch(request, env, ctx) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Codigo',
      'Access-Control-Max-Age': '86400',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const json = (o, status = 200) => new Response(JSON.stringify(o),
      { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    try {
      const url = new URL(request.url);
      if (url.pathname === '/vapid' && env.DB) { await esquema(env.DB); return json({ publicKey: (await clavesVapid(env.DB)).publicKey }); }
      if (url.pathname !== '/api') return json({ app: NOMBRE });
      if (!env.DB) throw fallo(500, 'Falta enlazar la base de datos (DB) al Worker.');
      await esquema(env.DB);
      return json(await api(request, env.DB, ctx));
    } catch (e) {
      if (!e.status) console.error(e);
      return json({ error: e.status ? e.message : 'Error del servidor' }, e.status || 500);
    }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(cron(env.DB)); },
};

const fallo = (status, msg) => Object.assign(new Error(msg), { status });
const parse = s => JSON.parse(s);

// ───────────── Fechas (siempre en hora de Madrid) ─────────────
const hoyMadrid = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
const horaMadrid = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
const suma = (f, n) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = f => new Date(f + 'T12:00:00Z').getUTCDay();
const numDia = f => Math.round(Date.parse(f + 'T00:00:00Z') / 864e5);
const esFecha = f => typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f) && !isNaN(Date.parse(f)) && suma(f, 0) === f;

// ───────────── Base de datos ─────────────
let listo = false;
async function esquema(db) {
  if (listo) return;
  await db.batch([
    'CREATE TABLE IF NOT EXISTS casas (id TEXT PRIMARY KEY, datos TEXT NOT NULL, v INTEGER NOT NULL, creada TEXT NOT NULL, avisada TEXT)',
    'CREATE TABLE IF NOT EXISTS codigos (codigo TEXT PRIMARY KEY, casa TEXT NOT NULL, persona TEXT NOT NULL)',
    'CREATE INDEX IF NOT EXISTS codigos_casa ON codigos (casa)',
    'CREATE INDEX IF NOT EXISTS casas_creada ON casas (creada)',
    // estado: '' sin hacer · 'espera' marcada y pendiente de confirmar · 'hecha'
    "CREATE TABLE IF NOT EXISTS plan (casa TEXT, fecha TEXT, tarea TEXT, persona TEXT, estado TEXT NOT NULL DEFAULT '', manual INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (casa, fecha, tarea))",
    "CREATE TABLE IF NOT EXISTS extras (casa TEXT, id TEXT, nombre TEXT, euros REAL, persona TEXT, fecha TEXT, estado TEXT NOT NULL DEFAULT '', PRIMARY KEY (casa, id))",
    'CREATE TABLE IF NOT EXISTS pagas (casa TEXT, semana TEXT, persona TEXT, euros REAL, pagada TEXT, PRIMARY KEY (casa, semana, persona))',
    // Reglas de paga con las que se cerró cada semana, para que un cambio posterior no altere lo ya ganado.
    'CREATE TABLE IF NOT EXISTS reglas (casa TEXT, semana TEXT, datos TEXT, PRIMARY KEY (casa, semana))',
    // Cambio de una tarea por otra. estado: 'propuesto' (falta que acepte «para») · 'aceptado' (falta el visto bueno de quien organiza)
    'CREATE TABLE IF NOT EXISTS cambios (casa TEXT, id TEXT, de TEXT, para TEXT, f1 TEXT, t1 TEXT, f2 TEXT, t2 TEXT, estado TEXT NOT NULL, PRIMARY KEY (casa, id))',
    'CREATE TABLE IF NOT EXISTS comidas (casa TEXT, fecha TEXT, turno TEXT, plato TEXT, ingredientes TEXT, persona TEXT, comprada TEXT, PRIMARY KEY (casa, fecha, turno))',
    'CREATE TABLE IF NOT EXISTS subs (casa TEXT, persona TEXT, endpoint TEXT, p256dh TEXT, auth TEXT, PRIMARY KEY (casa, endpoint))',
    'CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT)',
  ].map(s => db.prepare(s)));
  listo = true;
}
const LETRAS = 'abcdefghjkmnpqrstuvwxyz23456789';
function azar(n) {
  let s = '';
  while (s.length < n) for (const b of crypto.getRandomValues(new Uint8Array(n))) if (b < 248 && s.length < n) s += LETRAS[b % 31];
  return s;
}
const limpiarCodigo = c => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ───────────── Validar la configuración ─────────────
const txt = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (x, min, max, def) => { const v = Number(x); return x !== '' && x != null && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def; };
const ent = (...a) => Math.round(num(...a));
const euro = x => Math.round(num(x, 0, 1000, 0) * 100) / 100;
const COLORES = ['#2467d1', '#c2410c', '#7a3fd0', '#0b7a6f', '#b8236b', '#8a6100', '#3f7d20', '#5b5f97'];

function validar(c, antes) {
  if (!c || typeof c !== 'object') throw fallo(400, 'Configuración no válida');
  const hoy = hoyMadrid();
  const viejas = new Map((antes?.personas || []).map(p => [p.id, p]));
  if (!Array.isArray(c.personas) || !Array.isArray(c.tareas)) throw fallo(400, 'Configuración no válida');
  const usados = new Set(), idNuevo = new Map();
  const personas = c.personas.slice(0, 12).map((p, i) => {
    const nombre = txt(p?.n, 20);
    if (!nombre) throw fallo(400, 'Falta el nombre de alguien');
    const vieja = viejas.get(p.id);
    const id = vieja && !usados.has(p.id) ? p.id : 'p' + azar(5);
    usados.add(id);
    idNuevo.set(p.id, id); // las personas nuevas llegan con un id provisional, que también usan las tareas
    const edad = ent(p.edad, 1, 110, 30);
    return {
      id, n: nombre, edad,
      edadEn: vieja && edadDe(vieja, hoy) === edad ? vieja.edadEn : hoy,
      ...(vieja && edadDe(vieja, hoy) === edad ? { edad: vieja.edad } : {}),
      c: /^#[0-9a-f]{6}$/i.test(p.c) ? p.c : COLORES[i % COLORES.length],
      org: !!p.org, carga: ent(p.carga, 1, 3, 2),
      libra: [...new Set((Array.isArray(p.libra) ? p.libra : []).map(Number).filter(d => d >= 0 && d <= 6 && Number.isInteger(d)))],
      paga: ['euros', 'estrellas', 'no'].includes(p.paga) ? p.paga : 'no',
      euros: euro(p.euros),
    };
  });
  if (personas.length < 1) throw fallo(400, 'Hace falta al menos una persona');
  if (!personas.some(p => p.org)) throw fallo(400, 'Alguien tiene que organizar la casa');
  if (new Set(personas.map(p => p.n.toLowerCase())).size < personas.length) throw fallo(400, 'Hay dos personas con el mismo nombre. Añade una inicial para distinguirlas.');
  const ids = new Set(personas.map(p => p.id)), ts = new Set();
  const tareas = c.tareas.slice(0, 60).map(t => {
    const n = txt(t?.n, 40);
    if (!n) throw fallo(400, 'Falta el nombre de una tarea');
    let id = /^[a-z0-9-]{1,24}$/.test(t.id || '') ? t.id : 'x' + azar(6);
    if (ts.has(id)) id = 'x' + azar(6);
    ts.add(id);
    const quien = Array.isArray(t.quien) ? [...new Set(t.quien.map(q => idNuevo.get(q)).filter(Boolean))] : [];
    return {
      id, n, e: txt(t.e, 8) || '✅', pt: ent(t.pt, 1, 3, 1), cada: ent(t.cada, 1, 30, 1),
      min: ent(t.min, 0, 99, 0), max: ent(t.max, 0, 120, 120),
      cu: !!t.cu, quien: quien.length ? quien : null, on: t.on !== false,
    };
  });
  const g = c.paga || {};
  const paga = {
    modo: ['fija', 'porcentaje', 'tarea', 'no'].includes(g.modo) ? g.modo : 'no',
    dia: ent(g.dia, 0, 6, 5), umbral: ent(g.umbral, 10, 100, 75),
    precio: [1, 2, 3].map((_, i) => euro(g.precio?.[i])),
  };
  const k = c.casa || {};
  const casa = { perros: ent(k.perros, 0, 9, 0), gatos: ent(k.gatos, 0, 9, 0), plantas: !!k.plantas, jardin: !!k.jardin, lavavajillas: !!k.lavavajillas, banos: ent(k.banos, 1, 6, 1) };
  const m = c.comidas || antes?.comidas || {};
  const compra = idNuevo.get(m.compra);
  const comidas = { on: !!m.on, compra: compra || personas.find(p => p.org).id };
  // El día de paga nuevo vale cuando acaba la semana en curso, para no contar ningún día dos veces.
  let cortes = antes?.cortes || [{ desde: hoy, dia: paga.dia }];
  if (antes) {
    const { fin } = semana(cortes, hoy);
    cortes = cortes.filter(x => x.desde <= fin);
    if (cortes[cortes.length - 1].dia !== paga.dia) cortes = [...cortes, { desde: suma(fin, 1), dia: paga.dia }].slice(-12);
  }
  return { nombre: txt(c.nombre, 30) || 'Mi casa', personas, tareas, paga, casa, comidas, cortes, confirmar: !!c.confirmar };
}
// La edad se guarda con la fecha en que se apuntó, y va subiendo sola cada año.
function edadDe(p, hoy) {
  let a = Number(hoy.slice(0, 4)) - Number(p.edadEn.slice(0, 4));
  if (hoy.slice(5) < p.edadEn.slice(5)) a--;
  return p.edad + Math.max(0, a);
}
// Semana de la paga que contiene f: acaba el día de paga. Tras un cambio (o al empezar) puede ser más corta.
function semana(cortes, f) {
  let i = cortes.length - 1;
  while (i > 0 && cortes[i].desde > f) i--;
  const c = cortes[i];
  const fin = suma(f, (c.dia - dow(f) + 7) % 7), ini = suma(fin, -6);
  return { ini: ini < c.desde ? c.desde : ini, fin };
}

// ───────────── Reparto ─────────────
const trozo = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const CARGA = [0, .5, 1, 1.5];
function capacidad(p, edad) { return CARGA[p.carga] * (edad < 6 ? .4 : edad < 9 ? .55 : edad < 13 ? .75 : 1); }
const tope = edad => edad < 9 ? 1 : edad < 13 ? 3 : 99;
const sabe = (t, p, edad) => t.quien ? t.quien.includes(p.id) : edad >= t.min && edad <= t.max;
const sirve = (t, p, f, edad) => sabe(t, p, edad) && !p.libra.includes(dow(f));
const toca = (t, f) => t.on && (t.cada === 1 || numDia(f) % t.cada === trozo(t.id) % t.cada);

// Reparte un día. «previas» son las filas ya guardadas (de ese día y de los anteriores): se respetan.
function repartir(casaId, d, f, previas) {
  const filas = [], edad = Object.fromEntries(d.personas.map(p => [p.id, edadDe(p, f)]));
  const T = new Map(d.tareas.map(t => [t.id, t])), deHoy = new Map(), carga = {}, cuenta = {};
  for (const p of d.personas) { carga[p.id] = 0; cuenta[p.id] = 0; }
  for (const r of previas) {
    if (r.fecha === f) deHoy.set(r.tarea, r);
    const t = T.get(r.tarea);
    if (!t || t.cu || !(r.persona in carga) || r.fecha > f || r.fecha <= suma(f, -7)) continue;
    carga[r.persona] += t.pt;
    if (r.fecha === f) cuenta[r.persona]++;
  }
  const libres = [];
  for (const t of d.tareas) {
    if (!toca(t, f)) continue;
    // Si por edad no puede hacerla nadie de la casa, no se pone (vuelve sola cuando alguien cumpla los años).
    if (!d.personas.some(p => sabe(t, p, edad[p.id]))) continue;
    if (t.cu) {
      for (const p of d.personas) if (sirve(t, p, f, edad[p.id]) && !deHoy.has(t.id + '@' + p.id)) filas.push({ fecha: f, tarea: t.id + '@' + p.id, persona: p.id });
    } else if (!deHoy.has(t.id)) libres.push({ t, pueden: d.personas.filter(p => sirve(t, p, f, edad[p.id])) });
  }
  // Primero las que puede hacer menos gente y las más pesadas.
  libres.sort((a, b) => a.pueden.length - b.pueden.length || b.t.pt - a.t.pt || (a.t.id < b.t.id ? -1 : 1));
  for (const { t, pueden } of libres) {
    let mejor = null, nota = Infinity;
    for (const p of pueden) {
      if (cuenta[p.id] >= tope(edad[p.id])) continue;
      const cap = capacidad(p, edad[p.id]);
      const n = (carga[p.id] + t.pt) / cap + cuenta[p.id] * 1.5 / cap + trozo(casaId + f + t.id + p.id) / 2 ** 32 * 2;
      if (n < nota) { nota = n; mejor = p; }
    }
    if (mejor) { carga[mejor.id] += t.pt; cuenta[mejor.id]++; }
    filas.push({ fecha: f, tarea: t.id, persona: mejor ? mejor.id : null });
  }
  return filas;
}

const leerPlan = async (db, casa, desde) =>
  (await db.prepare('SELECT fecha, tarea, persona, estado, manual FROM plan WHERE casa = ? AND fecha >= ?').bind(casa, desde).all()).results;

async function guardarFilas(db, casa, filas) {
  // D1 admite 100 parámetros por consulta.
  const ops = [];
  for (let i = 0; i < filas.length; i += 24) {
    const g = filas.slice(i, i + 24);
    ops.push(db.prepare(`INSERT OR IGNORE INTO plan (casa, fecha, tarea, persona) VALUES ${g.map(() => '(?, ?, ?, ?)').join(', ')}`)
      .bind(...g.flatMap(r => [casa, r.fecha, r.tarea, r.persona])));
  }
  if (ops.length) await db.batch(ops);
}
// Deja repartidos hoy y los 6 días siguientes. Devuelve todas las filas desde «desde».
async function asegurarPlan(db, casa, d, desde, forzar = false) {
  const hoy = hoyMadrid();
  const filas = await leerPlan(db, casa, desde);
  const hay = new Set(filas.map(r => r.fecha)), nuevas = [];
  for (let i = 0; i <= 6; i++) {
    const f = suma(hoy, i);
    if (!forzar && hay.has(f)) continue;
    const g = repartir(casa, d, f, [...filas, ...nuevas]);
    nuevas.push(...g);
  }
  if (!nuevas.length) return filas;
  await guardarFilas(db, casa, nuevas);
  return leerPlan(db, casa, desde); // si dos móviles lo hicieron a la vez, vale lo guardado
}

// ───────────── Paga ─────────────
const reglaDe = d => ({ paga: d.paga, personas: Object.fromEntries(d.personas.map(p => [p.id, { paga: p.paga, euros: p.euros }])), pts: Object.fromEntries(d.tareas.map(t => [t.id, t.pt])) });
const red = x => Math.round((x + Number.EPSILON) * 100) / 100;
function cuentas(filas, extras, regla, s, pid, hoy) {
  const x = { total: 0, hechas: 0, espera: 0, perdidas: 0 };
  let sueltas = 0;
  for (const r of filas) {
    if (r.persona !== pid || r.fecha < s.ini || r.fecha > s.fin) continue;
    x.total++;
    if (r.estado === 'hecha') { x.hechas++; sueltas += regla.paga.precio[(regla.pts[r.tarea.split('@')[0]] || 1) - 1] || 0; }
    else if (r.estado === 'espera') x.espera++;
    else if (!seMarca(regla.cortes, r.fecha, hoy) && r.fecha < hoy) x.perdidas++;
  }
  let ex = 0;
  for (const e of extras) if (e.persona === pid && e.estado === 'hecha' && e.fecha >= s.ini && e.fecha <= s.fin) ex += e.euros;
  const p = regla.personas[pid], g = regla.paga;
  if (!p || p.paga !== 'euros') return { ...x, extra: red(ex), base: 0, euros: red(ex), necesita: 0 };
  // Una semana corta (la primera, o tras cambiar el día) paga su parte.
  const dias = numDia(s.fin) - numDia(s.ini) + 1, base = red(p.euros * dias / 7);
  const necesita = g.modo === 'porcentaje' ? Math.ceil(x.total * g.umbral / 100) : 0;
  const euros = g.modo === 'fija' ? base : g.modo === 'tarea' ? sueltas
    : g.modo === 'porcentaje' ? (x.hechas >= necesita ? base : base * x.hechas / x.total) : 0;
  return { ...x, extra: red(ex), base: g.modo === 'tarea' || g.modo === 'no' ? 0 : base, euros: red(red(euros) + ex), necesita, dias };
}
// Se marca lo de hoy y lo de días anteriores de la misma semana de paga; lo del último día, hasta las 12:00 del siguiente.
function seMarca(cortes, f, hoy) {
  if (f > hoy) return false;
  return f >= semana(cortes, hoy).ini || (f === suma(hoy, -1) && horaMadrid() < 12);
}
function semanasAnteriores(d, creada, hoy) {
  const out = [];
  let s = semana(d.cortes, hoy);
  while (out.length < SEMANAS_PAGA) {
    const f = suma(s.ini, -1);
    if (f < creada) break;
    s = semana(d.cortes, f);
    out.push(s);
  }
  return out;
}
async function resumenPagas(db, casa, d, creada, filas, hoy) {
  const act = semana(d.cortes, hoy), ant = semanasAnteriores(d, creada, hoy);
  const desde = ant.length ? ant[ant.length - 1].ini : act.ini;
  const [ex, pg, rg] = (await db.batch([
    db.prepare("SELECT id, nombre, euros, persona, fecha, estado FROM extras WHERE casa = ? AND (estado != 'hecha' OR fecha >= ?)").bind(casa, desde),
    db.prepare('SELECT semana, persona, euros, pagada FROM pagas WHERE casa = ? AND semana >= ?').bind(casa, desde),
    db.prepare('SELECT semana, datos FROM reglas WHERE casa = ? AND semana >= ?').bind(casa, desde),
  ])).map(r => r.results);
  const reglas = new Map(rg.map(r => [r.semana, parse(r.datos)]));
  const pagado = new Map(pg.map(r => [r.semana + '|' + r.persona, r]));
  const nombres = new Map(d.personas.map(p => [p.id, p]));
  const de = s => {
    const regla = { ...(reglas.get(s.ini) || reglaDe(d)), cortes: d.cortes };
    const ids = Object.keys(regla.personas).filter(i => nombres.has(i));
    return ids.map(pid => {
      const x = cuentas(filas, ex, regla, s, pid, hoy), y = pagado.get(s.ini + '|' + pid);
      return { persona: pid, n: nombres.get(pid).n, tipo: regla.personas[pid].paga, modo: regla.paga.modo, umbral: regla.paga.umbral, ...x, ...(y ? { euros: y.euros, pagada: y.pagada.slice(0, 10) } : {}) };
    });
  };
  // Una semana en la que nadie abrió la app no tiene reparto, y no genera paga.
  return { extras: ex, actual: { ...act, filas: de(act) }, anteriores: ant.filter(s => filas.some(r => r.fecha >= s.ini && r.fecha <= s.fin)).map(s => ({ ...s, filas: de(s).filter(r => r.euros > 0 || r.pagada || r.espera) })) };
}

// ───────────── Comidas ─────────────
// Se elige desde hoy hasta el domingo de la semana que viene.
const finComidas = hoy => suma(hoy, 13 - (dow(hoy) + 6) % 7);
const TURNOS = ['comida', 'cena'];
async function leerComidas(db, casa, hoy) {
  const [a, b] = (await db.batch([
    db.prepare('SELECT fecha, turno, plato, ingredientes, persona, comprada FROM comidas WHERE casa = ? AND fecha >= ? ORDER BY fecha, turno').bind(casa, suma(hoy, -7)),
    db.prepare('SELECT plato, ingredientes FROM comidas WHERE casa = ? ORDER BY fecha DESC LIMIT 200').bind(casa),
  ])).map(r => r.results);
  // Platos ya usados en la casa, para no volver a escribir sus ingredientes.
  const platos = new Map();
  for (const r of b) if (!platos.has(r.plato.toLowerCase())) platos.set(r.plato.toLowerCase(), { plato: r.plato, ingredientes: parse(r.ingredientes) });
  return { menu: a.map(r => ({ ...r, ingredientes: parse(r.ingredientes) })), platos: [...platos.values()] };
}
const porComprar = (menu, hoy) => menu.filter(c => c.fecha >= hoy && !c.comprada && c.ingredientes.length);

// ───────────── Cambios de tareas ─────────────
// Un cambio vale mientras las dos tareas sigan pendientes, sean de quien eran y cada uno pueda hacer la del otro.
function cambioVale(d, filas, c, hoy) {
  const x = filas.find(r => r.fecha === c.f1 && r.tarea === c.t1), y = filas.find(r => r.fecha === c.f2 && r.tarea === c.t2);
  const de = d.personas.find(p => p.id === c.de), para = d.personas.find(p => p.id === c.para);
  const t1 = d.tareas.find(t => t.id === c.t1), t2 = d.tareas.find(t => t.id === c.t2);
  return !!(x && y && de && para && t1 && t2 && de !== para && c.f1 >= hoy && c.f2 >= hoy && !x.estado && !y.estado && x.persona === c.de && y.persona === c.para
    && sabe(t1, para, edadDe(para, hoy)) && sabe(t2, de, edadDe(de, hoy)));
}

// ───────────── API ─────────────
async function leerCasa(db, id) {
  const c = await db.prepare('SELECT datos, v, creada FROM casas WHERE id = ?').bind(id).first();
  if (!c) throw fallo(401, 'Esa casa ya no existe');
  return { id, d: parse(c.datos), v: c.v, creada: c.creada };
}
async function estado(db, casa, yo) {
  const { id, d, v, creada } = casa, hoy = hoyMadrid();
  const ant = semanasAnteriores(d, creada, hoy);
  const desde = ant.length ? ant[ant.length - 1].ini : semana(d.cortes, hoy).ini;
  const filas = await asegurarPlan(db, id, d, desde);
  const pg = await resumenPagas(db, id, d, creada, filas, hoy);
  const org = yo.org, vis = suma(hoy, -7);
  const mio = s => ({ ...s, filas: org ? s.filas : s.filas.filter(r => r.persona === yo.id) });
  const personas = d.personas.map(p => {
    const { edadEn, edad, euros, ...r } = p;
    return { ...r, edad: edadDe(p, hoy), ...(org || p.id === yo.id ? { euros } : {}) };
  });
  const out = {
    v, hoy, yo: yo.id, nombre: d.nombre, personas, tareas: d.tareas, confirmar: d.confirmar, paga: d.paga, casa: d.casa,
    // La fila lleva si aún se puede marcar, para no repetir la regla en la app.
    plan: filas.filter(r => r.fecha >= vis || r.estado === 'espera').map(r => ({ f: r.fecha, t: r.tarea, p: r.persona, s: r.estado, m: seMarca(d.cortes, r.fecha, hoy) ? 1 : 0 })),
    extras: pg.extras.filter(e => org || !e.persona || e.persona === yo.id),
    semana: mio(pg.actual), anteriores: pg.anteriores.map(mio),
  };
  out.comidas = d.comidas || { on: false, compra: d.personas.find(p => p.org).id };
  if (out.comidas.on) Object.assign(out, await leerComidas(db, id, hoy));
  const cs = (await db.prepare('SELECT id, de, para, f1, t1, f2, t2, estado FROM cambios WHERE casa = ?').bind(id).all()).results;
  out.cambios = cs.filter(c => (org || c.de === yo.id || c.para === yo.id) && cambioVale(d, filas, c, hoy));
  if (org) out.codigos = Object.fromEntries((await db.prepare('SELECT codigo, persona FROM codigos WHERE casa = ?').bind(id).all()).results.map(r => [r.persona, r.codigo]));
  return out;
}

async function api(request, db, ctx) {
  let b = {};
  if (request.method === 'POST') {
    const t = await request.text();
    if (t.length > 60000) throw fallo(413, 'Demasiados datos');
    try { b = parse(t); } catch { throw fallo(400, 'Petición no válida'); }
    if (!b || typeof b !== 'object') throw fallo(400, 'Petición no válida');
  } else if (request.method !== 'GET') throw fallo(405, 'Método no permitido');

  if (b.accion === 'crear') return crear(db, b);

  const codigo = limpiarCodigo(request.headers.get('X-Codigo'));
  const quien = codigo.length === 12 && await db.prepare('SELECT casa, persona FROM codigos WHERE codigo = ?').bind(codigo).first();
  if (!quien) throw fallo(401, 'Ese código no existe o ha cambiado. Pide uno nuevo a quien organiza la casa.');
  const casa = await leerCasa(db, quien.casa), { id, d } = casa;
  const yo = d.personas.find(p => p.id === quien.persona);
  if (!yo) throw fallo(401, 'Ya no estás en esta casa');
  if (request.method === 'GET') return estado(db, casa, yo);

  const hoy = hoyMadrid();
  const org = () => { if (!yo.org) throw fallo(403, 'Solo puede hacerlo quien organiza la casa'); };
  const nombre = p => d.personas.find(x => x.id === p)?.n || '';
  const persona = p => { if (!nombre(p)) throw fallo(400, 'Persona no válida'); return p; };
  const titulo = t => { const x = d.tareas.find(y => y.id === t.split('@')[0]); return x ? x.n.toLowerCase() : 'una tarea'; };
  const organizan = d.personas.filter(p => p.org && p.id !== yo.id).map(p => p.id);
  const cuando = f => f === hoy ? 'hoy' : f === suma(hoy, 1) ? 'mañana' : diaTexto(f);
  const avisar = (a, cuerpo, url) => { if (a.length) ctx?.waitUntil(empujar(db, id, a, cuerpo, url)); };
  const fila = async () => {
    if (!esFecha(b.fecha) || typeof b.tarea !== 'string') throw fallo(400, 'Petición no válida');
    const r = await db.prepare('SELECT persona, estado FROM plan WHERE casa = ? AND fecha = ? AND tarea = ?').bind(id, b.fecha, b.tarea).first();
    if (!r) throw fallo(404, 'Esa tarea ya no está. Vuelve a abrir la app.');
    return r;
  };
  const poner = e => db.prepare('UPDATE plan SET estado = ? WHERE casa = ? AND fecha = ? AND tarea = ?').bind(e, id, b.fecha, b.tarea).run();
  const cerrada = async (f, p) => {
    const s = semana(d.cortes, f).ini;
    if (await db.prepare('SELECT 1 FROM pagas WHERE casa = ? AND semana = ? AND persona = ?').bind(id, s, p).first()) throw fallo(409, 'Esa semana ya está pagada');
  };

  // Una tarea extra hecha después de cobrar la semana cuenta para la siguiente.
  const fechaExtra = async p => {
    const s = semana(d.cortes, hoy);
    return p && await db.prepare('SELECT 1 FROM pagas WHERE casa = ? AND semana = ? AND persona = ?').bind(id, s.ini, p).first() ? suma(s.fin, 1) : hoy;
  };

  switch (b.accion) {
    case 'marcar': {
      const r = await fila();
      if (r.persona !== yo.id && !yo.org) throw fallo(403, 'Cada uno marca solo sus tareas');
      if (!r.persona) throw fallo(400, 'Primero elige quién la hace');
      if (!seMarca(d.cortes, b.fecha, hoy)) throw fallo(403, 'Esa tarea ya no se puede marcar');
      if (!yo.org && r.estado === 'hecha' && d.confirmar) throw fallo(403, 'Ya está confirmada');
      await cerrada(b.fecha, r.persona);
      const e = !b.hecho ? '' : d.confirmar && !yo.org ? 'espera' : 'hecha';
      await poner(e);
      if (e && e !== r.estado && r.persona === yo.id) avisar(e === 'espera' ? organizan : d.personas.map(p => p.id).filter(p => p !== yo.id),
        e === 'espera' ? `${yo.n} dice que ha terminado: ${titulo(b.tarea)}. ¿Lo confirmas?` : `${yo.n} ha terminado: ${titulo(b.tarea)} ✅`);
      break;
    }
    case 'confirmar': {
      org();
      const r = await fila();
      if (r.estado !== 'espera') break;
      await cerrada(b.fecha, r.persona);
      await poner(b.ok ? 'hecha' : '');
      avisar([r.persona].filter(p => p !== yo.id), b.ok ? `¡Confirmado! ${titulo(b.tarea)} ✅` : `${yo.n} dice que falta algo en: ${titulo(b.tarea)}. Échale otro vistazo.`);
      break;
    }
    case 'asignar': {
      org();
      const r = await fila();
      if (b.tarea.includes('@')) throw fallo(400, 'Esa tarea es de cada uno');
      if (b.fecha < hoy || r.estado) throw fallo(403, 'Esa tarea ya no se puede cambiar de persona');
      persona(b.persona);
      await db.prepare("UPDATE plan SET persona = ?, manual = 1 WHERE casa = ? AND fecha = ? AND tarea = ? AND estado = ''").bind(b.persona, id, b.fecha, b.tarea).run();
      if (b.persona !== yo.id && b.persona !== r.persona) avisar([b.persona], `Ahora te toca: ${titulo(b.tarea)} (${cuando(b.fecha)}).`);
      break;
    }
    case 'cambio-proponer': {
      const filas = await leerPlan(db, id, hoy);
      const y = filas.find(r => r.fecha === b.f2 && r.tarea === b.t2);
      const c = { de: yo.id, para: y?.persona, f1: b.f1, t1: b.t1, f2: b.f2, t2: b.t2 };
      if (!cambioVale(d, filas, c, hoy)) throw fallo(400, 'Esas dos tareas no se pueden cambiar');
      // Una propuesta por tarea: la nueva sustituye a la anterior. De paso se limpian las de días pasados.
      await db.batch([
        db.prepare('DELETE FROM cambios WHERE casa = ? AND (f1 < ? OR f2 < ? OR (de = ? AND f1 = ? AND t1 = ?))').bind(id, hoy, hoy, yo.id, c.f1, c.t1),
        db.prepare("INSERT INTO cambios (casa, id, de, para, f1, t1, f2, t2, estado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'propuesto')").bind(id, azar(8), c.de, c.para, c.f1, c.t1, c.f2, c.t2),
      ]);
      avisar([c.para], `${yo.n} te propone un cambio: tú haces ${titulo(c.t1)} (${cuando(c.f1)}) y ${yo.n} hace ${titulo(c.t2)} (${cuando(c.f2)}).`);
      break;
    }
    case 'cambio-responder': case 'cambio-aprobar': case 'cambio-cancelar': {
      const aprobar = b.accion === 'cambio-aprobar';
      const c = await db.prepare('SELECT * FROM cambios WHERE casa = ? AND id = ?').bind(id, String(b.id || '')).first();
      if (!c) throw fallo(404, 'Ese cambio ya no está');
      const borrar = db.prepare('DELETE FROM cambios WHERE casa = ? AND id = ?').bind(id, c.id);
      if (b.accion === 'cambio-cancelar') { if (c.de !== yo.id) throw fallo(403, 'Solo puede cancelarlo quien lo propuso'); await borrar.run(); break; }
      if (aprobar) org(); else if (c.para !== yo.id) throw fallo(403, 'Ese cambio no es para ti');
      if (c.estado !== (aprobar ? 'aceptado' : 'propuesto')) throw fallo(409, 'Ese cambio ya está respondido');
      const otros = [c.de, ...(aprobar ? [c.para] : [])].filter(p => p !== yo.id);
      if (!b.ok) { await borrar.run(); avisar(otros, `${yo.n} ha dicho que no al cambio de ${titulo(c.t1)} por ${titulo(c.t2)}.`); break; }
      if (!cambioVale(d, await leerPlan(db, id, hoy), c, hoy)) { await borrar.run(); throw fallo(409, 'Ese cambio ya no se puede hacer: una de las tareas ha cambiado'); }
      // Si uno de los dos organiza, ya ha dado su visto bueno al proponerlo o al aceptarlo.
      if (!aprobar && !yo.org && !d.personas.find(p => p.id === c.de).org) {
        await db.prepare("UPDATE cambios SET estado = 'aceptado' WHERE casa = ? AND id = ?").bind(id, c.id).run();
        avisar(organizan, `${nombre(c.de)} y ${yo.n} quieren cambiarse ${titulo(c.t1)} por ${titulo(c.t2)}. ¿Te parece bien?`);
        break;
      }
      const pasar = db.prepare("UPDATE plan SET persona = ?, manual = 1 WHERE casa = ? AND fecha = ? AND tarea = ? AND persona = ? AND estado = ''");
      await db.batch([pasar.bind(c.para, id, c.f1, c.t1, c.de), pasar.bind(c.de, id, c.f2, c.t2, c.para), borrar]);
      avisar(otros, `Cambio hecho: ${nombre(c.para)} hace ${titulo(c.t1)} (${cuando(c.f1)}) y ${nombre(c.de)} hace ${titulo(c.t2)} (${cuando(c.f2)}).`);
      break;
    }
    case 'comida': {
      // El primero que elige un hueco se lo queda.
      if (!d.comidas?.on) throw fallo(400, 'Esta casa no usa las comidas');
      if (!esFecha(b.fecha) || !TURNOS.includes(b.turno)) throw fallo(400, 'Petición no válida');
      if (b.fecha < hoy || b.fecha > finComidas(hoy)) throw fallo(403, 'Solo se eligen comidas desde hoy hasta la semana que viene');
      const plato = txt(b.plato, 60);
      if (!plato || !Array.isArray(b.ingredientes)) throw fallo(400, 'Falta el plato');
      const ing = b.ingredientes.map(x => txt(x, 80)).filter(Boolean).slice(0, 40);
      const r = await db.prepare('INSERT OR IGNORE INTO comidas (casa, fecha, turno, plato, ingredientes, persona) VALUES (?, ?, ?, ?, ?, ?)').bind(id, b.fecha, b.turno, plato, JSON.stringify(ing), yo.id).run();
      if (!r.meta?.changes) throw fallo(409, 'Alguien se te ha adelantado: ese hueco ya está elegido');
      break;
    }
    case 'comida-quitar': {
      org();
      await db.prepare('DELETE FROM comidas WHERE casa = ? AND fecha = ? AND turno = ? AND fecha >= ?').bind(id, String(b.fecha), String(b.turno), hoy).run();
      break;
    }
    case 'compra': {
      // Se marcan los huecos que salían en la lista: lo que se elija después vuelve a salir como pendiente.
      if (!yo.org && d.comidas?.compra !== yo.id) throw fallo(403, 'La compra la marca quien la hace');
      const hs = (Array.isArray(b.huecos) ? b.huecos : []).slice(0, 40).map(h => String(h).split('|')).filter(([f, t]) => esFecha(f) && TURNOS.includes(t));
      if (!hs.length) throw fallo(400, 'Petición no válida');
      await db.batch(hs.map(([f, t]) => b.hecho
        ? db.prepare('UPDATE comidas SET comprada = ? WHERE casa = ? AND fecha = ? AND turno = ? AND comprada IS NULL').bind(hoy, id, f, t)
        : db.prepare('UPDATE comidas SET comprada = NULL WHERE casa = ? AND fecha = ? AND turno = ? AND comprada = ?').bind(id, f, t, hoy)));
      break;
    }
    case 'config': { org(); await configurar(db, casa, b, yo); break; }
    case 'codigo': {
      org(); persona(b.persona);
      if (b.persona === yo.id) throw fallo(400, 'Tu propio código lo tiene que cambiar otra persona que organice');
      await db.batch([
        db.prepare('DELETE FROM codigos WHERE casa = ? AND persona = ?').bind(id, b.persona),
        db.prepare('DELETE FROM subs WHERE casa = ? AND persona = ?').bind(id, b.persona),
        db.prepare('INSERT INTO codigos (codigo, casa, persona) VALUES (?, ?, ?)').bind(azar(12), id, b.persona),
      ]);
      break;
    }
    case 'pagar': {
      org();
      const pid = String(b.persona || '');
      if (!esFecha(b.semana)) throw fallo(400, 'Petición no válida');
      if (b.pagada) {
        const e = await estado(db, casa, yo);
        const s = [e.semana, ...e.anteriores].find(x => x.ini === b.semana), r = s?.filas.find(x => x.persona === pid);
        if (!r) throw fallo(404, 'Esa semana ya no está');
        if (s.fin > hoy) throw fallo(400, 'Esa semana todavía no ha acabado');
        if (r.espera) throw fallo(409, `Antes confirma las tareas de ${r.n} que están en espera`);
        await db.prepare('INSERT OR IGNORE INTO pagas (casa, semana, persona, euros, pagada) VALUES (?, ?, ?, ?, ?)').bind(id, s.ini, pid, r.euros, new Date().toISOString()).run();
        if (pid !== yo.id && r.euros > 0) avisar([pid], `Paga recibida: ${eur(r.euros)} 🎉`, './#paga');
      } else await db.prepare('DELETE FROM pagas WHERE casa = ? AND semana = ? AND persona = ?').bind(id, b.semana, pid).run();
      break;
    }
    case 'extra-crear': {
      org();
      const n = txt(b.n, 60), e = euro(b.euros);
      if (!n || !e) throw fallo(400, 'Escribe la tarea y cuánto se paga');
      const { c } = await db.prepare("SELECT COUNT(*) AS c FROM extras WHERE casa = ? AND estado != 'hecha'").bind(id).first();
      if (c >= 20) throw fallo(400, 'Ya hay 20 tareas extra abiertas');
      await db.prepare('INSERT INTO extras (casa, id, nombre, euros) VALUES (?, ?, ?, ?)').bind(id, azar(8), n, e).run();
      avisar(d.personas.filter(p => p.id !== yo.id && p.paga === 'euros').map(p => p.id), `Tarea extra: ${n}, por ${eur(e)}. El primero que la haga se lo lleva.`, './#paga');
      break;
    }
    case 'extra-hecha': {
      // Quien organiza puede apuntarla a otra persona (por ejemplo, a un niño sin móvil).
      const p = yo.org ? persona(b.persona) : yo.id;
      const e = d.confirmar && !yo.org ? 'espera' : 'hecha';
      const r = await db.prepare("UPDATE extras SET persona = ?, fecha = ?, estado = ? WHERE casa = ? AND id = ? AND estado = ''").bind(p, await fechaExtra(p), e, id, String(b.id || '')).run();
      if (!r.meta?.changes) throw fallo(409, 'Alguien se te ha adelantado: esa ya está cogida');
      if (e === 'espera') avisar(organizan, `${yo.n} dice que ha hecho una tarea extra. ¿La confirmas?`, './#paga');
      break;
    }
    case 'extra-confirmar': {
      org();
      // Cuenta para la semana en que se confirma, así nunca cae en una ya pagada.
      const x = await db.prepare("SELECT persona FROM extras WHERE casa = ? AND id = ? AND estado = 'espera'").bind(id, String(b.id || '')).first();
      if (!x) break;
      if (b.ok) await db.prepare("UPDATE extras SET estado = 'hecha', fecha = ? WHERE casa = ? AND id = ? AND estado = 'espera'").bind(await fechaExtra(x.persona), id, String(b.id || '')).run();
      else await db.prepare("UPDATE extras SET estado = '', persona = NULL, fecha = NULL WHERE casa = ? AND id = ? AND estado = 'espera'").bind(id, String(b.id || '')).run();
      break;
    }
    case 'extra-borrar': { org(); await db.prepare("DELETE FROM extras WHERE casa = ? AND id = ? AND estado = ''").bind(id, String(b.id || '')).run(); break; }
    case 'avisos': {
      const s = b.sub || {};
      if (!urlPush(s.endpoint)) throw fallo(400, 'Este navegador no permite avisos');
      if (b.activar) {
        if (typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string' || s.keys.p256dh.length > 200 || s.keys.auth.length > 100) throw fallo(400, 'Suscripción no válida');
        const { c } = await db.prepare('SELECT COUNT(*) AS c FROM subs WHERE casa = ? AND endpoint != ?').bind(id, s.endpoint).first();
        if (c >= HUECO_AVISOS) throw fallo(400, `Esta casa ya tiene ${HUECO_AVISOS} móviles con avisos`);
        await db.prepare('INSERT OR REPLACE INTO subs (casa, persona, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)').bind(id, yo.id, s.endpoint, s.keys.p256dh, s.keys.auth).run();
        ctx?.waitUntil(empujar(db, id, [yo.id], 'Avisos activados. Así te llegarán.'));
      } else await db.prepare('DELETE FROM subs WHERE casa = ? AND endpoint = ?').bind(id, s.endpoint).run();
      return { ok: true };
    }
    case 'borrar-casa': {
      org();
      if (txt(b.nombre, 30).toLowerCase() !== d.nombre.toLowerCase()) throw fallo(400, 'El nombre de la casa no coincide');
      await db.batch(['codigos', 'plan', 'extras', 'pagas', 'reglas', 'subs', 'cambios', 'comidas'].map(t => db.prepare(`DELETE FROM ${t} WHERE casa = ?`).bind(id))
        .concat(db.prepare('DELETE FROM casas WHERE id = ?').bind(id)));
      return { ok: true };
    }
    default: throw fallo(400, 'Acción no válida');
  }
  const ahora = await leerCasa(db, id);
  return estado(db, ahora, ahora.d.personas.find(p => p.id === yo.id));
}

async function crear(db, b) {
  const hoy = hoyMadrid();
  const { c } = await db.prepare('SELECT COUNT(*) AS c FROM casas WHERE creada = ?').bind(hoy).first();
  if (c >= MAX_CASAS_DIA) throw fallo(429, 'Hoy se han creado demasiadas casas. Prueba mañana.');
  // «yo» es la posición en la lista de quien la crea; siempre organiza.
  const lista = b.config?.personas, i = ent(b.yo, 0, 11, 0);
  if (!Array.isArray(lista) || !lista[i]) throw fallo(400, 'Di quién eres tú');
  lista[i].org = true;
  const d = validar(b.config, null), id = azar(16);
  const cs = d.personas.map(p => [azar(12), p.id]);
  await db.batch([
    db.prepare('INSERT INTO casas (id, datos, v, creada) VALUES (?, ?, 1, ?)').bind(id, JSON.stringify(d), hoy),
    ...cs.map(([k, p]) => db.prepare('INSERT INTO codigos (codigo, casa, persona) VALUES (?, ?, ?)').bind(k, id, p)),
  ]);
  return { codigo: cs[i][0], ...(await estado(db, await leerCasa(db, id), d.personas[i])) };
}

async function configurar(db, casa, b, yo) {
  const { id, d, v, creada } = casa, hoy = hoyMadrid();
  if (b.v !== v) throw fallo(409, 'Alguien ha cambiado la configuración mientras tanto. Vuelve a abrirla.');
  const n = validar(b.config, d);
  if (!n.personas.some(p => p.id === yo.id && p.org)) throw fallo(400, 'No puedes quitarte a ti. Que lo haga otra persona que organice.');
  const ops = [];
  // Congela las reglas de las semanas ya acabadas.
  for (const s of semanasAnteriores(d, creada, hoy))
    ops.push(db.prepare('INSERT OR IGNORE INTO reglas (casa, semana, datos) VALUES (?, ?, ?)').bind(id, s.ini, JSON.stringify(reglaDe(d))));
  const cs = new Set(n.personas.map(p => p.id)), antes = new Set(d.personas.map(p => p.id));
  for (const p of n.personas) if (!antes.has(p.id)) ops.push(db.prepare('INSERT INTO codigos (codigo, casa, persona) VALUES (?, ?, ?)').bind(azar(12), id, p.id));
  // Se vuelve a repartir lo que queda sin hacer desde hoy, salvo lo que se cambió a mano y sigue valiendo.
  const T = new Set(n.tareas.filter(t => t.on && !t.cu).map(t => t.id));
  for (const r of await leerPlan(db, id, hoy))
    if (!r.estado && !(r.manual && T.has(r.tarea) && cs.has(r.persona)))
      ops.push(db.prepare("DELETE FROM plan WHERE casa = ? AND fecha = ? AND tarea = ? AND estado = ''").bind(id, r.fecha, r.tarea));
  // De quien se quita no queda nada: ni su nombre, ni su edad, ni sus pagas. Lo que ya hizo se queda sin nombre, para que hoy no se vuelva a repartir.
  // «fuera» es de casas antiguas, que guardaban aparte a quien se quitaba.
  for (const { id: p } of [...(d.fuera || []), ...d.personas].filter(p => !cs.has(p.id))) {
    for (const t of ['codigos', 'subs', 'pagas']) ops.push(db.prepare(`DELETE FROM ${t} WHERE casa = ? AND persona = ?`).bind(id, p));
    ops.push(
      db.prepare("DELETE FROM plan WHERE casa = ? AND persona = ? AND (estado != 'hecha' OR tarea LIKE '%@%')").bind(id, p),
      db.prepare('UPDATE plan SET persona = NULL WHERE casa = ? AND persona = ?').bind(id, p),
      db.prepare("DELETE FROM extras WHERE casa = ? AND persona = ? AND estado = 'hecha'").bind(id, p),
      db.prepare("UPDATE extras SET persona = NULL, fecha = NULL, estado = '' WHERE casa = ? AND persona = ?").bind(id, p),
      db.prepare('DELETE FROM cambios WHERE casa = ? AND (de = ? OR para = ?)').bind(id, p, p),
      db.prepare('UPDATE comidas SET persona = NULL WHERE casa = ? AND persona = ?').bind(id, p),
      db.prepare('UPDATE reglas SET datos = json_remove(datos, ?) WHERE casa = ?').bind('$.personas.' + p, id),
    );
  }
  const r = await db.prepare('UPDATE casas SET datos = ?, v = v + 1 WHERE id = ? AND v = ?').bind(JSON.stringify(n), id, v).run();
  if (!r.meta?.changes) throw fallo(409, 'Alguien ha cambiado la configuración mientras tanto. Vuelve a abrirla.');
  await db.batch(ops);
  await asegurarPlan(db, id, n, suma(hoy, -7), true);
}

// ───────────── Avisos ─────────────
const eur = n => n.toLocaleString('es-ES', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }) + ' €';
const lista = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' y ' + a[a.length - 1];
const diaTexto = f => new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(f + 'T12:00:00Z'));
// Solo servicios de avisos conocidos: el worker no debe llamar a cualquier dirección que le manden.
function urlPush(u) {
  if (typeof u !== 'string' || u.length > 1000) return false;
  try {
    const { protocol, hostname: h } = new URL(u);
    return protocol === 'https:' && (h === 'fcm.googleapis.com' || h === 'web.push.apple.com' || h.endsWith('.push.apple.com') || h.endsWith('.push.services.mozilla.com') || h.endsWith('.notify.windows.com'));
  } catch { return false; }
}
async function clavesVapid(db) {
  const f = await db.prepare("SELECT v FROM config WHERE k = 'vapid'").first();
  if (f) return parse(f.v);
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const v = { publicKey: b64u(await crypto.subtle.exportKey('raw', k.publicKey)), privateJwk: await crypto.subtle.exportKey('jwk', k.privateKey) };
  await db.prepare("INSERT OR IGNORE INTO config (k, v) VALUES ('vapid', ?)").bind(JSON.stringify(v)).run();
  return parse((await db.prepare("SELECT v FROM config WHERE k = 'vapid'").first()).v);
}
async function empujar(db, casa, personas, cuerpo, url = './') {
  try {
    const subs = (await db.prepare('SELECT persona, endpoint, p256dh, auth FROM subs WHERE casa = ?').bind(casa).all()).results.filter(s => personas.includes(s.persona));
    if (!subs.length) return;
    const v = await clavesVapid(db), carga = JSON.stringify({ title: NOMBRE, body: cuerpo, url });
    await Promise.all(subs.map(async s => {
      try {
        const r = await enviarPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, carga, v);
        if (r === 404 || r === 410) await db.prepare('DELETE FROM subs WHERE casa = ? AND endpoint = ?').bind(casa, s.endpoint).run();
      } catch {}
    }));
  } catch (e) { console.error(e); }
}
// Cada minuto, de 20:00 a 20:59, avisa a unas pocas casas que aún no tienen el aviso de hoy.
async function cron(db) {
  if (!db || horaMadrid() !== 20) return;
  await esquema(db);
  const hoy = hoyMadrid();
  if (new Date().getUTCMinutes() === 59) await db.batch([
    db.prepare('DELETE FROM comidas WHERE fecha < ?').bind(suma(hoy, -DIAS_COMIDAS)),
    db.prepare('DELETE FROM cambios WHERE f1 < ? OR f2 < ?').bind(hoy, hoy),
  ]);
  const cs = (await db.prepare("SELECT id FROM casas WHERE COALESCE(avisada, '') < ? AND id IN (SELECT casa FROM subs) LIMIT ?").bind(hoy, CASAS_POR_CRON).all()).results;
  for (const { id } of cs) {
    await db.prepare('UPDATE casas SET avisada = ? WHERE id = ?').bind(hoy, id).run();
    try { await avisoDiario(db, await leerCasa(db, id), hoy); } catch (e) { console.error(e); }
  }
}
async function avisoDiario(db, casa, hoy) {
  const { id, d } = casa, yo = d.personas.find(p => p.org);
  const e = await estado(db, casa, yo);
  const nombre = t => (d.tareas.find(x => x.id === t.split('@')[0])?.n || 'una tarea').toLowerCase();
  const espera = e.plan.filter(r => r.s === 'espera').length + e.extras.filter(x => x.estado === 'espera').length;
  const aprobar = e.cambios.filter(c => c.estado === 'aceptado').length;
  const compra = e.comidas.on && porComprar(e.menu, hoy).length;
  // Los domingos se recuerda elegir las comidas de la semana que empieza.
  const libres = e.comidas.on && dow(hoy) === 0 ? 14 - e.menu.filter(c => c.fecha > hoy && c.fecha <= suma(hoy, 7)).length : 0;
  const deben = [...e.anteriores, ...(e.semana.fin === hoy ? [e.semana] : [])].flatMap(s => s.filas).filter(r => r.euros > 0 && !r.pagada);
  for (const p of d.personas) {
    const m = [];
    const pend = e.plan.filter(r => r.f === hoy && r.p === p.id && !r.s).map(r => nombre(r.t));
    if (pend.length) m.push(`Te falta hoy: ${lista(pend)}.`);
    if (p.org && espera) m.push(`Hay ${espera === 1 ? '1 tarea' : espera + ' tareas'} por confirmar.`);
    if (p.org && aprobar) m.push(`Hay ${aprobar === 1 ? '1 cambio de tareas' : aprobar + ' cambios de tareas'} esperando tu visto bueno.`);
    const propuestos = e.cambios.filter(c => c.estado === 'propuesto' && c.para === p.id).length;
    if (propuestos) m.push(`Te han propuesto ${propuestos === 1 ? 'un cambio de tarea' : propuestos + ' cambios de tareas'}.`);
    if (compra && e.comidas.compra === p.id) m.push('Falta hacer la compra de las comidas elegidas.');
    if (libres) m.push(`¿Qué queréis comer la semana que viene? ${libres === 1 ? 'Queda 1 hueco libre' : `Quedan ${libres} huecos libres`}.`);
    if (p.org && deben.length) m.push(`Paga pendiente: ${lista([...new Set(deben.map(r => r.n))].map(n => `${n} ${eur(red(deben.filter(r => r.n === n).reduce((a, r) => a + r.euros, 0)))}`))}.`);
    if (m.length) await empujar(db, id, [p.id], m.join(' '), m.length === 1 && libres ? './#comidas' : m.length === 1 && p.org && deben.length ? './#paga' : './');
  }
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
  const p = b64u(enc(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:avisos@example.com' })));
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

