'use strict';
const SERVER = 'https://team-house.carlosmerinoclaret.workers.dev';
const LS = 'team-house';

// ───────────── Tareas que se proponen ─────────────
// pt: esfuerzo (1 fácil, 2 media, 3 dura) · min/max: edad · cada: cada cuántos días · cu: la hace cada uno la suya
const CATALOGO = [
  { id: 'juguetes', n: 'Recoger los juguetes', e: '🧸', pt: 1, min: 3, max: 9, cu: true },
  { id: 'ropa-cesto', n: 'Ropa sucia al cesto', e: '🧦', pt: 1, min: 3, max: 9, cu: true },
  { id: 'cama', n: 'Hacer la cama', e: '🛏️', pt: 1, min: 6, max: 17, cu: true },
  { id: 'mesa', n: 'Poner la mesa', e: '🍽️', pt: 1, min: 5 },
  { id: 'quitar-mesa', n: 'Quitar la mesa', e: '🥛', pt: 1, min: 6 },
  { id: 'perro-comida', n: 'Dar de comer al perro', e: '🥣', pt: 1, min: 6, si: c => c.perros },
  { id: 'perro-m', n: 'Pasear al perro por la mañana', e: '🐕', pt: 2, min: 13, si: c => c.perros },
  { id: 'perro-t', n: 'Pasear al perro por la tarde', e: '🦮', pt: 2, min: 13, si: c => c.perros },
  { id: 'perro-ayuda', n: 'Acompañar en el paseo del perro', e: '🐾', pt: 1, min: 6, max: 12, si: c => c.perros },
  { id: 'gato-comida', n: 'Comida y agua del gato', e: '🐈', pt: 1, min: 6, si: c => c.gatos },
  { id: 'gato-arena', n: 'Limpiar el arenero', e: '🧹', pt: 2, min: 12, cada: 2, si: c => c.gatos },
  { id: 'plantas', n: 'Regar las plantas', e: '🪴', pt: 1, min: 5, cada: 3, si: c => c.plantas },
  { id: 'jardin', n: 'Cuidar el jardín', e: '🌿', pt: 3, min: 14, cada: 7, si: c => c.jardin },
  { id: 'basura', n: 'Bajar la basura', e: '🗑️', pt: 1, min: 9 },
  { id: 'lavavajillas', n: 'Poner y vaciar el lavavajillas', e: '✨', pt: 2, min: 9, si: c => c.lavavajillas },
  { id: 'platos', n: 'Fregar los platos', e: '🧽', pt: 2, min: 10, si: c => !c.lavavajillas },
  { id: 'barrer', n: 'Barrer', e: '🧹', pt: 2, min: 9, cada: 2 },
  { id: 'fregar', n: 'Fregar el suelo', e: '🪣', pt: 3, min: 13, cada: 3 },
  { id: 'polvo', n: 'Quitar el polvo', e: '🪶', pt: 1, min: 8, cada: 7 },
  { id: 'lavadora', n: 'Poner la lavadora y tender', e: '🧺', pt: 2, min: 13, cada: 2 },
  { id: 'doblar', n: 'Recoger y doblar la ropa', e: '👕', pt: 1, min: 9, cada: 2 },
  ...[1, 2, 3, 4, 5, 6].map(i => ({ id: 'bano' + i, n: i === 1 ? 'Limpiar el baño' : `Limpiar el baño ${i}`, e: '🛁', pt: 3, min: 13, cada: 4, si: c => c.banos >= i })),
  { id: 'cocinar', n: 'Hacer la comida', e: '🍳', pt: 2, min: 16, on: false },
  { id: 'compra', n: 'Hacer la compra', e: '🛒', pt: 2, min: 16, cada: 4, on: false },
];
const COLORES = ['#2467d1', '#c2410c', '#7a3fd0', '#0b7a6f', '#b8236b', '#8a6100', '#3f7d20', '#5b5f97'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const ORDEN = [1, 2, 3, 4, 5, 6, 0];
const ESFUERZO = ['', 'Fácil', 'Media', 'Dura'];
const pagaSugerida = edad => edad < 9 ? 2 : edad < 12 ? 4 : edad < 14 ? 6 : edad < 16 ? 10 : 15;

// ───────────── Utilidades ─────────────
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const copia = o => JSON.parse(JSON.stringify(o));
const eur = n => n.toLocaleString('es-ES', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }) + ' €';
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const mas = (f, n) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fechaTxt = (f, o) => new Intl.DateTimeFormat('es-ES', { timeZone: 'UTC', ...o }).format(new Date(f + 'T12:00:00Z'));
const diaTxt = f => f === S.hoy ? 'Hoy' : f === mas(S.hoy, 1) ? 'Mañana' : f === mas(S.hoy, -1) ? 'Ayer' : (t => t[0].toUpperCase() + t.slice(1))(fechaTxt(f, { weekday: 'long', day: 'numeric' }));
const leerLS = k => { try { return JSON.parse(localStorage.getItem(LS + k)); } catch { return null; } };
const ponerLS = (k, v) => { try { v == null ? localStorage.removeItem(LS + k) : localStorage.setItem(LS + k, JSON.stringify(v)); } catch {} };
let tToast;
function toast(t) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(tToast); tToast = setTimeout(() => e.hidden = true, 4000); }
const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const camiseta = (p, cl = '') => `<span class="cam ${cl}" style="--c:${esc(p.c)}" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M16 5 3 12l4 11 6-2v22h22V21l6 2 4-11-13-7c-1 4-4 6-8 6s-7-2-8-6z"/></svg><span>${esc([...(p.n || '?')][0].toUpperCase())}</span></span>`;

// ───────────── Estado ─────────────
let codigo = leerLS('-codigo'), S = codigo ? leerLS('-estado') : null;
let vista = 'hoy', fecha = null;   // día que se mira (null: hoy)
let C = null, sucio = false;       // configuración que se está editando
let paso = -1;                     // paso de las preguntas iniciales (-1: portada)
let enCurso = 0, abiertos = {};
const yo = () => S.personas.find(p => p.id === S.yo);
const P = id => S.personas.find(p => p.id === id);
const T = id => S.tareas.find(t => t.id === id.split('@')[0]) || { n: 'Tarea quitada', e: '▫️', pt: 1 };

async function pedir(cuerpo, cod = codigo) {
  let r;
  try {
    r = await fetch(SERVER + '/api', { method: cuerpo ? 'POST' : 'GET', cache: 'no-store',
      headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(cod ? { 'X-Codigo': cod } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  } catch { throw new Error('Sin conexión. Inténtalo otra vez.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Error del servidor'), { status: r.status });
  return j;
}
function guardarEstado(e) { S = e; ponerLS('-estado', e); }
async function cargar() {
  if (!codigo || enCurso) return;
  try { const e = await pedir(); if (enCurso) return; guardarEstado(e); if (!sucio && !$('#hoja').open) pintar(); }
  catch (e) {
    if (e.status === 401) { salir(); toast(e.message); }
    else if (!S) $('#app').innerHTML = `<div class="stack"><h1>Team House</h1><p>${esc(e.message)}</p><button class="btn main" data-a="reintentar">Reintentar</button></div>`;
  }
}
// Manda un cambio y pinta lo que diga el servidor (también si falla, para no enseñar algo que no se guardó).
async function hacer(cuerpo, ok) {
  enCurso++;
  try { const e = await pedir(cuerpo); guardarEstado(e); if (ok) toast(ok); return true; }
  catch (e) { toast(e.message); if (e.status === 401) { salir(); return false; } try { guardarEstado(await pedir()); } catch {} return false; }
  finally { enCurso--; if (S && !sucio) pintar(); }
}
function salir() { codigo = null; S = null; C = null; sucio = false; paso = -1; vista = 'hoy'; ponerLS('-codigo', null); ponerLS('-estado', null); ponerLS('-avisos', null); pintar(); }
async function entrar(cod) {
  cod = String(cod).replace(/^.*#c=/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (cod.length !== 12) { toast('El código tiene 12 letras y números'); return; }
  try { const e = await pedir(null, cod); codigo = cod; ponerLS('-codigo', cod); guardarEstado(e); C = null; sucio = false; paso = -1; vista = 'hoy'; pintar(); toast(`¡Hola, ${yo().n}!`); }
  catch (e) { toast(e.message); if (!S) pintar(); }
}
const verCodigo = c => c.replace(/(.{4})(?=.)/g, '$1-');
const enlace = c => location.origin + location.pathname + '#c=' + c;

// ───────────── Pantallas ─────────────
function pintar() {
  const y = scrollY;
  if (paso >= 0) $('#app').innerHTML = preguntas();
  else if (!S) $('#app').innerHTML = codigo ? '<p class="soft">Cargando…</p>' : portada();
  else $('#app').innerHTML = (vista === 'paga' ? vPaga() : vista === 'casa' ? vCasa() : vHoy()) + nav();
  $('#app').className = paso >= 0 ? 'wiz' : '';
  document.querySelectorAll('details[data-d]').forEach(d => { d.open = !!abiertos[d.dataset.d]; d.ontoggle = () => abiertos[d.dataset.d] = d.open; });
  scrollTo(0, y);
}
function portada() {
  const eq = ['A', 'L', 'E', 'M'].map((n, i) => camiseta({ n, c: COLORES[i] }, 'xl')).join('');
  return `<div class="stack" style="gap:22px;padding-top:8vh"><div class="row" style="gap:2px">${eq}</div>
  <div class="stack"><h1 style="font-size:40px">Team House</h1><p>Las tareas de casa, repartidas entre todos según la edad y los días de cada uno.</p></div>
  <button class="btn main wide" data-a="empezar">Montar mi casa</button>
  <form class="card stack" data-f="entrar"><label class="f">¿Ya tienes un código?<input type="text" id="cod" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="abcd-efgh-jkmn"></label><button class="btn wide">Entrar en mi casa</button></form></div>`;
}
const nav = () => {
  const n = yo().org ? porConfirmar() : 0;
  return `<nav class="nav" aria-label="Secciones">${[['hoy', '📋', 'Tareas'], ['paga', yo().paga === 'estrellas' && !yo().org ? '⭐' : '💶', yo().paga === 'estrellas' && !yo().org ? 'Estrellas' : 'Paga'], ['casa', yo().org ? '🏠' : '👤', yo().org ? 'Casa' : 'Yo']]
    .map(([v, e, t]) => `<button data-a="ir" data-v="${v}" class="${vista === v ? 'on' : ''}" ${vista === v ? 'aria-current="page"' : ''}><span aria-hidden="true">${e}</span>${t}${v === 'hoy' && n ? `<i class="pill" style="font-style:normal" aria-label="${n} por confirmar">${n}</i>` : ''}</button>`).join('')}</nav>`;
};
const porConfirmar = () => S.plan.filter(r => r.s === 'espera').length + S.extras.filter(e => e.estado === 'espera').length;

// ── Tareas del día ──
function filaTarea(r, conQuien) {
  const t = T(r.t), p = P(r.p), mia = r.p === S.yo, org = yo().org;
  const puede = p && r.m && (mia || org) && !(r.s === 'hecha' && !org && S.confirmar);
  const cl = r.s === 'hecha' ? 'on' : r.s === 'espera' ? 'wait' : '', st = `style="--c:${p ? esc(p.c) : 'var(--line)'}"`;
  const est = r.s === 'hecha' ? 'hecha' : r.s === 'espera' ? 'por confirmar' : 'pendiente';
  const caja = puede ? `<button class="chk ${cl}" ${st} data-a="marcar" data-f="${r.f}" data-t="${esc(r.t)}" aria-pressed="${!!r.s}" aria-label="${esc(t.n)}: ${est}">${TICK}</button>` : `<span class="chk ${cl}" ${st} role="img" aria-label="${est}">${TICK}</span>`;
  const cambia = org && !r.t.includes('@') && !r.s && r.f >= S.hoy;
  return `<div class="item ${r.s === 'hecha' ? 'done' : ''}">${caja}<span class="em" aria-hidden="true">${esc(t.e)}</span><div class="grow"><div class="tn">${esc(t.n)}</div>${r.s === 'espera' ? '<div class="soft">Por confirmar</div>' : conQuien ? `<div class="soft">${esc(p ? p.n : 'Sin asignar')}</div>` : ''}</div>${cambia ? `<button class="btn sm" data-a="asignar" data-f="${r.f}" data-t="${esc(r.t)}" aria-label="Cambiar quién hace ${esc(t.n)}">${p ? 'Cambiar' : 'Elegir'}</button>` : ''}</div>`;
}
function vHoy() {
  const f = fecha || S.hoy, y = yo(), dia = S.plan.filter(r => r.f === f);
  const mias = dia.filter(r => r.p === y.id), sueltas = dia.filter(r => !P(r.p));
  const min = mas(S.hoy, -7), max = mas(S.hoy, 6);
  let h = `<div class="row sp"><div><h1>${esc(diaTxt(f))}</h1><p class="soft">${esc(S.nombre)} · ${fechaTxt(f, { day: 'numeric', month: 'long' })}</p></div>
   <div class="row" style="gap:6px"><button class="btn sm" data-a="dia" data-n="-1" aria-label="Día anterior" ${f <= min ? 'disabled' : ''}>‹</button>${f !== S.hoy ? '<button class="btn sm" data-a="dia" data-n="0">Hoy</button>' : ''}<button class="btn sm" data-a="dia" data-n="1" aria-label="Día siguiente" ${f >= max ? 'disabled' : ''}>›</button></div></div>`;
  const esp = y.org ? S.plan.filter(r => r.s === 'espera') : [], exs = y.org ? S.extras.filter(e => e.estado === 'espera') : [];
  if (esp.length + exs.length) h += `<h2>Por confirmar</h2><div class="list">${esp.map(r => confirma(T(r.t).e, T(r.t).n, P(r.p), r.f, `data-f="${r.f}" data-t="${esc(r.t)}"`)).join('')}${exs.map(e => confirma('💪', e.nombre, P(e.persona), e.fecha, `data-x="${esc(e.id)}"`)).join('')}</div>`;
  if (!leerLS('-instalada') && !matchMedia('(display-mode: standalone)').matches && !navigator.standalone) h += instalar();
  else if (pushOk() && Notification.permission !== 'denied' && leerLS('-avisos') !== codigo && !leerLS('-sin-avisos')) h += pedirAvisos();
  // Los más pequeños ven sus tareas en grande.
  if (y.edad < 9) {
    const hechas = mias.filter(r => r.s).length;
    h += `<h2>Tus tareas, ${esc(y.n)}</h2>`;
    h += mias.length ? `<div class="big">${mias.map(r => `<button class="tile ${r.s ? 'on' : ''}" style="--c:${esc(y.c)}" data-a="marcar" data-f="${r.f}" data-t="${esc(r.t)}" aria-pressed="${!!r.s}" ${r.m && !(r.s === 'hecha' && S.confirmar && !y.org) ? '' : 'disabled'}><span class="em" aria-hidden="true">${r.s === 'hecha' ? '⭐' : r.s ? '👍' : esc(T(r.t).e)}</span>${esc(T(r.t).n)}</button>`).join('')}</div>${hechas === mias.length ? '<h2>¡Todo hecho! 🎉</h2>' : ''}` : '<div class="card">Hoy no te toca nada. ¡A jugar!</div>';
  } else {
    h += `<h2>${f === S.hoy ? 'Te toca' : 'Te toca ese día'}</h2>`;
    h += mias.length ? `<div class="list">${mias.map(r => filaTarea(r)).join('')}</div>` : '<div class="card soft">Nada asignado. Día libre.</div>';
  }
  if (sueltas.length) h += `<h2>Sin asignar</h2><p class="soft" style="margin-bottom:10px">Ese día no puede nadie de los que hacen esta tarea.</p><div class="list">${sueltas.map(r => filaTarea(r, true)).join('')}</div>`;
  if (y.org) h += '<button class="btn wide" style="margin-top:14px" data-a="tarea-nueva">Añadir una tarea</button>';
  const otros = S.personas.filter(p => p.id !== y.id).map(p => [p, dia.filter(r => r.p === p.id)]).filter(x => x[1].length);
  if (otros.length) h += `<h2>El resto del equipo</h2><div class="stack">${otros.map(([p, rs]) => `<details class="card" data-d="${esc(p.id)}" style="padding:8px 14px"><summary><span class="row">${camiseta(p)}<span>${esc(p.n)}<br><span class="soft" style="font-weight:500">${rs.filter(r => r.s === 'hecha').length} de ${rs.length} ${rs.length === 1 ? 'hecha' : 'hechas'}</span></span></span></summary><div style="margin:0 -14px">${rs.map(r => filaTarea(r)).join('')}</div></details>`).join('')}</div>`;
  return h;
}
const confirma = (e, n, p, f, d) => `<div class="item"><span class="em" aria-hidden="true">${esc(e)}</span><div class="grow"><div class="tn">${esc(n)}</div><div class="soft">${esc(p?.n || '')} · ${esc(diaTxt(f).toLowerCase())}</div></div><button class="btn sm" data-a="confirmar" data-ok="" ${d} aria-label="No está hecha: ${esc(n)}">No</button><button class="btn sm main" data-a="confirmar" data-ok="1" ${d} aria-label="Confirmar ${esc(n)}">Sí</button></div>`;
const pedirAvisos = () => `<div class="card stack" style="margin-top:16px"><h3>Activa los avisos en este móvil</h3><p class="soft">${yo().org ? 'Te avisa cuando haya algo que confirmar, si te falta una tarea a las 20:00 y cuando toque dar la paga.' : 'Te avisa si te falta una tarea a las 20:00, si te cambian una y cuando te confirmen las tuyas.'}</p><div class="row"><button class="btn sm main" data-a="avisos" data-ok="1">Activar avisos</button><button class="btn sm" data-a="sin-avisos">Ahora no</button></div></div>`;
const instalar = () => `<div class="card stack" style="margin-top:16px"><h3>Ponla en la pantalla de inicio</h3><p class="soft">${/iPhone|iPad/.test(navigator.userAgent) ? 'En Safari: Compartir → Añadir a pantalla de inicio. En iPhone hace falta para recibir avisos.' : 'En el menú del navegador: Añadir a pantalla de inicio.'} Si al abrirla te pide un código, es este:</p><div class="row sp wrap"><span class="code">${verCodigo(codigo)}</span><span class="row"><button class="btn sm" data-a="copiar" data-c="${verCodigo(codigo)}">Copiar</button><button class="btn sm" data-a="instalada">Listo</button></span></div></div>`;

// ── Paga y tareas extra ──
function tarjetaPaga(r, sem, pasada) {
  const p = P(r.persona) || { n: r.n, c: '#5b5f97' }, pct = r.total ? r.hechas / r.total * 100 : 0;
  let t;
  if (r.tipo === 'estrellas') t = r.hechas ? `⭐ ${plural(r.hechas, 'estrella', 'estrellas')} esta semana` : 'Todavía sin estrellas esta semana';
  else if (r.tipo !== 'euros') t = `${r.hechas} de ${plural(r.total, 'tarea hecha', 'tareas hechas')}`;
  else if (r.modo === 'fija') t = `Paga fija. Lleva ${r.hechas} de ${r.total} tareas.`;
  else if (r.modo === 'tarea') t = `${plural(r.hechas, 'tarea hecha', 'tareas hechas')} de ${r.total}.`;
  else if (r.modo === 'no') t = `${r.hechas} de ${r.total} tareas.`;
  else if (r.hechas >= r.necesita) t = `Paga entera conseguida con ${r.hechas} de ${r.total} tareas.`;
  else if (r.total - r.perdidas < r.necesita) t = `Ya no llega a la paga entera (${eur(r.base)}), pero cada tarea sigue sumando.`;
  else t = `${r.necesita - r.hechas === 1 ? 'Falta 1 tarea' : `Faltan ${r.necesita - r.hechas} tareas`} para la paga entera (${eur(r.base)}).`;
  if (r.espera) t += ` ${r.espera} por confirmar.`;
  if (r.extra) t += ` Incluye ${eur(r.extra)} de tareas extra.`;
  if (r.tipo === 'euros' && r.modo !== 'tarea' && r.modo !== 'no' && r.dias < 7) t += ` Semana corta: ${plural(r.dias, 'día', 'días')}.`;
  return `<div class="card stack" style="--c:${esc(p.c)}"><div class="row">${camiseta(p)}<h3 class="grow">${esc(p.n)}</h3>${r.tipo === 'euros' || r.euros ? `<strong style="font-size:22px">${eur(r.euros)}</strong>` : ''}</div>
   <div class="bar" role="img" aria-label="${Math.round(pct)} % hecho"><i style="width:${pct}%"></i>${r.tipo === 'euros' && r.modo === 'porcentaje' ? `<b style="left:${r.umbral}%"></b>` : ''}</div><p class="soft">${esc(t)}</p></div>`;
}
function vPaga() {
  const y = yo(), s = S.semana, solo = y.paga === 'estrellas' && !y.org;
  const nota = f => f.tipo === 'euros' ? 0 : f.tipo === 'estrellas' ? 1 : 2;
  let h = `<h1>${solo ? 'Tus estrellas' : 'Paga'}</h1><p class="soft">${solo ? 'Una por cada tarea hecha.' : `Semana del ${fechaTxt(s.ini, { day: 'numeric', month: 'short' })} al ${fechaTxt(s.fin, { day: 'numeric', month: 'short' })}. ${S.paga.modo === 'no' ? '' : `Se paga el ${DIAS[S.paga.dia]}.`}`}</p>`;
  if (solo) { const n = s.filas[0]?.hechas || 0; h += `<div class="card" style="margin-top:16px;text-align:center"><div style="font-size:34px;line-height:1.5">${n ? '⭐'.repeat(Math.min(n, 40)) : '☆ ☆ ☆'}</div><h2 style="margin:10px 0 0">${plural(n, 'estrella', 'estrellas')}</h2></div>`; return h; }
  h += `<div class="stack" style="margin-top:16px">${[...s.filas].sort((a, b) => nota(a) - nota(b)).map(r => tarjetaPaga(r, s)).join('')}</div>`;
  if (y.org && s.fin === S.hoy) { const d = s.filas.filter(r => r.euros > 0 || r.pagada); if (d.length) h += `<h2>Hoy toca pagar</h2><div class="list">${d.map(r => filaPaga(r, s)).join('')}</div>`; }
  const ab = S.extras.filter(e => !e.estado), mia = S.extras.filter(e => e.estado === 'espera' && !y.org);
  h += `<div class="row sp" style="margin:28px 0 10px"><h2 style="margin:0">Tareas extra</h2>${y.org ? '<button class="btn sm" data-a="extra-nueva">Añadir</button>' : ''}</div>`;
  h += ab.length + mia.length ? `<div class="list">${ab.map(e => `<div class="item"><span class="em" aria-hidden="true">💪</span><div class="grow"><div class="tn">${esc(e.nombre)}</div><div class="soft">${eur(e.euros)}</div></div>${y.org ? `<button class="btn sm danger" data-a="extra-borrar" data-x="${esc(e.id)}" aria-label="Quitar ${esc(e.nombre)}">Quitar</button>` : ''}<button class="btn sm main" data-a="extra-hecha" data-x="${esc(e.id)}">Hecha</button></div>`).join('')}${mia.map(e => `<div class="item"><span class="em" aria-hidden="true">⏳</span><div class="grow"><div class="tn">${esc(e.nombre)}</div><div class="soft">${eur(e.euros)} · por confirmar</div></div></div>`).join('')}</div>`
    : `<div class="card soft">${y.org ? 'Pon trabajos sueltos con precio, como lavar el coche. Quien lo haga primero se lo lleva.' : 'Ahora no hay ninguna.'}</div>`;
  const ant = S.anteriores.filter(x => x.filas.length);
  if (ant.length) h += `<h2>Semanas anteriores</h2><div class="list">${ant.map(x => x.filas.map(r => filaPaga(r, x)).join('')).join('')}</div>`;
  return h;
}
const filaPaga = (r, s) => `<div class="item"><div class="grow"><div class="tn">${esc(r.n)} · ${eur(r.euros)}</div><div class="soft">${fechaTxt(s.ini, { day: 'numeric', month: 'short' })} – ${fechaTxt(s.fin, { day: 'numeric', month: 'short' })}${r.espera ? ` · ${r.espera} por confirmar` : ''}</div></div>${yo().org ? `<button class="btn sm ${r.pagada ? '' : 'main'}" data-a="pagar" data-s="${s.ini}" data-p="${esc(r.persona)}" data-ok="${r.pagada ? '' : 1}">${r.pagada ? 'Pagada ✓' : 'Marcar pagada'}</button>` : `<span class="${r.pagada ? 'soft' : 'pill'}">${r.pagada ? 'Pagada ✓' : 'Pendiente'}</span>`}</div>`;

// ── Casa (quien organiza) o Yo ──
function vCasa() {
  const y = yo();
  let h = `<h1>${y.org ? esc(S.nombre) : esc(y.n)}</h1>`;
  if (y.org) {
    if (!sucio) C = config();
    h += `<h2>El equipo</h2><p class="soft" style="margin-bottom:10px">Manda a cada uno su enlace. Es personal: quien lo tenga entra como esa persona.</p><div class="list">${S.personas.map(p => `<div class="item">${camiseta(p)}<div class="grow"><div class="tn">${esc(p.n)}${p.id === S.yo ? ' (tú)' : ''}</div><div class="soft">${plural(p.edad, 'año', 'años')}${p.org ? ' · organiza' : ''}</div></div><button class="btn sm" data-a="invitar" data-p="${esc(p.id)}">${p.id === S.yo ? 'Mi código' : 'Invitar'}</button></div>`).join('')}</div>`;
    h += `<h2>Ajustes</h2><div class="stack">${[['personas', 'Personas', edPersonas], ['casa', 'Cómo es la casa', edCasa], ['tareas', 'Tareas', edTareas], ['paga', 'Paga y confirmación', edPaga]].map(([k, t, f]) => `<details class="card" data-d="${k}"><summary>${t}</summary><div class="stack">${f()}</div></details>`).join('')}</div>
     <div class="save row" id="guardar" ${sucio ? '' : 'hidden'}><button class="btn" data-a="descartar">Descartar</button><button class="btn main grow" data-a="guardar">Guardar cambios</button></div>`;
  }
  h += `<h2>Este móvil</h2><div class="card stack">${avisosHtml()}${y.org ? '' : `<div class="row sp wrap"><span>Tu código: <span class="code">${verCodigo(codigo)}</span></span><button class="btn sm" data-a="copiar" data-c="${verCodigo(codigo)}">Copiar</button></div>`}<button class="btn" data-a="salir">Salir de esta casa en este móvil</button></div>`;
  if (y.org) h += '<p style="text-align:center;margin-top:20px"><button class="link" data-a="borrar-casa">Borrar la casa y todos sus datos</button></p>';
  return h;
}
const config = () => copia({ v: S.v, nombre: S.nombre, confirmar: S.confirmar, personas: S.personas, tareas: S.tareas, paga: S.paga, casa: S.casa });

// ───────────── Preguntas iniciales y ajustes (los mismos trozos) ─────────────
const nueva = i => ({ id: 'n' + Math.random().toString(36).slice(2, 8), n: '', edad: '', c: COLORES[i % COLORES.length], org: false, carga: 2, libra: [], paga: 'no', euros: 0 });
function empezar() {
  C = leerLS('-borrador') || { nombre: '', confirmar: true, personas: [{ ...nueva(0), org: true }], tareas: [], paga: { modo: 'porcentaje', dia: 5, umbral: 75, precio: [.2, .5, 1] }, casa: { perros: 0, gatos: 0, plantas: false, jardin: false, lavavajillas: true, banos: 1 } };
  paso = 0; pintar(); scrollTo(0, 0);
}
// Añade o quita las tareas propuestas según cómo es la casa, sin tocar lo que ya se haya cambiado.
function ajustarTareas() {
  const hay = new Map(C.tareas.map(t => [t.id, t])), cat = new Set(CATALOGO.map(t => t.id));
  C.tareas = [...CATALOGO.filter(t => !t.si || t.si(C.casa)).map(({ si, ...t }) => hay.get(t.id) || { cada: 1, max: 120, cu: false, quien: null, on: true, ...t }), ...C.tareas.filter(t => !cat.has(t.id))];
}
const PASOS = [['¿Cómo es vuestra casa?', 'Así solo salen tareas que os hacen falta.', () => `<label class="f">Nombre de la casa<input type="text" maxlength="30" data-k="nombre" value="${esc(C.nombre)}" placeholder="Por ejemplo, Los García"></label>${edCasa()}`],
  ['¿Quién vive en casa?', 'La edad sirve para proponer tareas que cada uno pueda hacer.', () => edPersonas()],
  ['Tareas propuestas', 'Apaga las que no queráis y toca cualquiera para cambiarla.', () => edTareas()],
  ['¿Cómo va la paga?', 'Se puede cambiar cuando queráis.', () => edPaga()]];
function preguntas() {
  const [t, s, f] = PASOS[paso];
  return `<div class="prog" role="img" aria-label="Paso ${paso + 1} de 4">${PASOS.map((_, i) => `<i class="${i <= paso ? 'on' : ''}"></i>`).join('')}</div><h1>${t}</h1><p class="soft" style="margin:6px 0 18px">${s}</p><div class="stack">${f()}</div>
   <div class="save row"><button class="btn" data-a="paso" data-n="-1">Atrás</button><button class="btn main grow" data-a="paso" data-n="1">${paso === 3 ? 'Crear la casa' : 'Seguir'}</button></div>`;
}
const contador = (k, t, min, max) => `<div class="sw" style="cursor:default"><span id="l-${k}">${t}</span><span class="step"><button data-a="num" data-k="${k}" data-n="-1" data-min="${min}" data-max="${max}" aria-label="Menos: ${t}">−</button><output aria-labelledby="l-${k}">${C.casa[k]}</output><button data-a="num" data-k="${k}" data-n="1" data-min="${min}" data-max="${max}" aria-label="Más: ${t}">+</button></span></div>`;
const interruptor = (k, t, s = '') => `<label class="sw"><span>${t}${s ? `<small>${s}</small>` : ''}</span><input type="checkbox" data-k="${k}" ${k.split('.').reduce((o, x) => o[x], C) ? 'checked' : ''}></label>`;
const edCasa = () => `<div class="card">${contador('perros', '🐕 Perros', 0, 9)}${contador('gatos', '🐈 Gatos', 0, 9)}${contador('banos', '🛁 Baños', 1, 6)}${interruptor('casa.lavavajillas', '✨ Lavavajillas')}${interruptor('casa.plantas', '🪴 Plantas')}${interruptor('casa.jardin', '🌿 Jardín o patio')}</div>`;
const resumenP = p => [p.edad !== '' ? plural(p.edad, 'año', 'años') : 'falta la edad', p.org && 'organiza', p.libra.length && `libra ${ORDEN.filter(d => p.libra.includes(d)).map(d => DIAS[d].slice(0, 3)).join(', ')}`].filter(Boolean).join(' · ');
const edPersonas = () => `<div class="list">${C.personas.map((p, i) => `<button class="item" data-a="ed-persona" data-i="${i}">${camiseta(p)}<span class="grow"><span class="tn">${esc(p.n || (paso >= 0 && !i ? 'Tú' : 'Sin nombre'))}${paso >= 0 && !i && p.n ? ' (tú)' : ''}</span><br><span class="soft">${esc(resumenP(p))}</span></span><span class="soft">Editar</span></button>`).join('')}</div>${C.personas.length < 12 ? '<button class="btn wide" data-a="ed-persona" data-i="-1">Añadir a alguien</button>' : ''}`;
const cadaTxt = n => n === 1 ? 'cada día' : n === 7 ? 'una vez a la semana' : `cada ${n} días`;
const quienes = t => C.personas.filter(p => t.quien ? t.quien.includes(p.id) : p.edad >= t.min && p.edad <= t.max);
function edTareas() {
  const v = C.tareas.map((t, i) => [t, i, quienes(t)]).filter(x => x[2].length || x[0].on && x[0].quien);
  return `<div class="list">${v.map(([t, i, q]) => `<div class="item" style="padding-block:4px"><button class="item grow" style="padding:0" data-a="ed-tarea" data-i="${i}"><span class="em" aria-hidden="true">${esc(t.e)}</span><span class="grow" ${t.on ? '' : 'style="opacity:.55"'}><span class="tn">${esc(t.n)}</span><br><span class="soft">${cadaTxt(t.cada)[0].toUpperCase() + cadaTxt(t.cada).slice(1)} · ${q.length === C.personas.length && q.length > 1 ? 'todos' : esc(q.map(p => p.n).join(', ')) || 'nadie'}${t.cu ? ' · cada uno la suya' : ''}</span></span></button><input type="checkbox" data-t="${i}" ${t.on ? 'checked' : ''} aria-label="Usar ${esc(t.n)}"></div>`).join('')}</div><button class="btn wide" data-a="ed-tarea" data-i="-1">Añadir otra tarea</button>`;
}
const chips = (k, ops, v) => `<div class="chips">${ops.map(([x, t]) => `<button type="button" data-a="chip" data-k="${k}" data-v="${x}" aria-pressed="${Array.isArray(v) ? v.includes(x) : v === x}">${t}</button>`).join('')}</div>`;
function edPaga() {
  const g = C.paga, conPaga = C.personas.map((p, i) => [p, i]);
  const exp = { porcentaje: `Con el ${g.umbral} % de sus tareas o más, cobra la paga entera. Por debajo, cobra la parte que haya hecho.`, fija: 'Cobra siempre lo mismo, haga lo que haga.', tarea: 'Cada tarea hecha suma dinero, según lo dura que sea.', no: 'Sin paga semanal. Las tareas extra sí se pueden pagar.' };
  return `<div class="card stack">${chips('modo', [['porcentaje', 'Por cumplir'], ['fija', 'Fija'], ['tarea', 'Por tarea'], ['no', 'Sin paga']], g.modo)}<p class="soft">${exp[g.modo]}</p>
   ${g.modo === 'porcentaje' ? `<label class="f">Tareas para la paga entera<select data-k="paga.umbral">${[...new Set([50, 60, 70, 75, 80, 90, 100, g.umbral])].sort((a, b) => a - b).map(n => `<option value="${n}" ${n === g.umbral ? 'selected' : ''}>${n} %</option>`).join('')}</select></label>` : ''}
   ${g.modo === 'tarea' ? `<div class="row">${[1, 2, 3].map(i => `<label class="f grow">${ESFUERZO[i]} (€)<input type="number" inputmode="decimal" min="0" step="0.05" data-k="paga.precio.${i - 1}" value="${g.precio[i - 1]}"></label>`).join('')}</div>` : ''}
   ${g.modo !== 'no' ? `<label class="f">Día de paga<select data-k="paga.dia">${ORDEN.map(d => `<option value="${d}" ${d === g.dia ? 'selected' : ''}>${DIAS[d]}</option>`).join('')}</select></label>` : ''}</div>
   <div class="list">${conPaga.map(([p, i]) => `<div class="item">${camiseta(p)}<div class="grow"><div class="tn">${esc(p.n)}</div></div><select style="width:auto" data-k="personas.${i}.paga" aria-label="Qué recibe ${esc(p.n)}"><option value="no" ${p.paga === 'no' ? 'selected' : ''}>Nada</option><option value="estrellas" ${p.paga === 'estrellas' ? 'selected' : ''}>Estrellas</option><option value="euros" ${p.paga === 'euros' ? 'selected' : ''}>Paga</option></select>${p.paga === 'euros' && (g.modo === 'porcentaje' || g.modo === 'fija') ? `<label class="row" style="gap:4px"><input type="number" inputmode="decimal" min="0" step="0.5" style="width:78px" data-k="personas.${i}.euros" value="${p.euros}" aria-label="Euros a la semana para ${esc(p.n)}">€</label>` : ''}</div>`).join('')}</div>
   <div class="card">${interruptor('confirmar', 'Confirmar las tareas', 'Quien organiza da el visto bueno antes de que cuenten')}</div>`;
}

// ───────────── Hoja inferior ─────────────
let H = null; // lo que se edita en la hoja
function hoja(html) { const d = $('#hoja'); d.innerHTML = `<div class="stack">${html}</div>`; if (!d.open) d.showModal(); }
const cerrar = () => { H = null; $('#hoja').close(); };
const titulo = t => `<h2 id="hoja-t" style="margin:0">${t}</h2>`;
const pie = (ok, extra = '') => `<div class="row">${extra}<button class="btn" data-a="cerrar">Cancelar</button><button class="btn main grow" data-a="${ok}">Listo</button></div>`;
function hPersona() {
  const p = H.p, otros = paso < 0 && p.id === S?.yo || paso >= 0 && H.i === 0;
  hoja(`${titulo(H.i < 0 ? 'Añadir a alguien' : otros ? 'Tú' : esc(p.n) || 'Persona')}
   <div class="row" style="align-items:start"><label class="f grow">Nombre<input type="text" id="p-n" maxlength="20" value="${esc(p.n)}" autocomplete="off"></label><label class="f" style="width:96px">Edad<input type="number" id="p-e" inputmode="numeric" min="1" max="110" value="${p.edad}"></label></div>
   <div class="stack" style="padding:0;gap:8px"><h3>¿Qué días no puede?</h3>${chips('libra', ORDEN.map(d => [d, DIAS[d].slice(0, 3)]), p.libra)}</div>
   <div class="stack" style="padding:0;gap:8px"><h3>¿Cuántas tareas le tocan?</h3>${chips('carga', [[1, 'Pocas'], [2, 'Normal'], [3, 'Más']], p.carga)}</div>
   ${otros ? '' : `<label class="sw"><span>Es padre, madre o responsable<small>Puede añadir tareas, confirmarlas, dar la paga y cambiar los ajustes</small></span><input type="checkbox" id="p-o" ${p.org ? 'checked' : ''}></label>`}
   ${pie('ok-persona', H.i >= 0 && !otros ? '<button class="btn danger" data-a="quitar-persona">Quitar</button>' : '')}`);
}
function hTarea() {
  const t = H.t, propia = !CATALOGO.some(x => x.id === t.id);
  hoja(`${titulo(H.i < 0 ? 'Otra tarea' : 'Cambiar tarea')}
   <div class="row" style="align-items:start"><label class="f" style="width:76px">Dibujo<input type="text" id="t-e" maxlength="8" value="${esc(t.e)}" style="text-align:center"></label><label class="f grow">Nombre<input type="text" id="t-n" maxlength="40" value="${esc(t.n)}"></label></div>
   <label class="f">Cada cuánto toca<select id="t-c">${[...new Set([1, 2, 3, 4, 5, 7, 14, t.cada])].sort((a, b) => a - b).map(n => `<option value="${n}" ${n === t.cada ? 'selected' : ''}>${n === 14 ? 'cada dos semanas' : cadaTxt(n)}</option>`).join('')}</select></label>
   <div class="stack" style="padding:0;gap:8px"><h3>¿Cuánto cuesta?</h3>${chips('pt', [[1, 'Fácil'], [2, 'Media'], [3, 'Dura']], t.pt)}</div>
   <div class="stack" style="padding:0;gap:8px"><h3>¿Quién puede hacerla?</h3>${chips('quien', C.personas.map(p => [p.id, esc(p.n)]), quienes(t).map(p => p.id))}</div>
   <label class="sw"><span>Cada uno hace la suya<small>Como hacer la cama: les sale a todos, no se reparte</small></span><input type="checkbox" id="t-cu" ${t.cu ? 'checked' : ''}></label>
   ${pie('ok-tarea', H.i >= 0 && propia ? '<button class="btn danger" data-a="quitar-tarea">Quitar</button>' : '')}`);
}
function leerHoja() {
  if (H?.p) { H.p.n = $('#p-n').value.trim(); H.p.edad = $('#p-e').value === '' ? '' : Math.round(+$('#p-e').value); if ($('#p-o')) H.p.org = $('#p-o').checked; }
  if (H?.t) { H.t.n = $('#t-n').value.trim(); H.t.e = $('#t-e').value.trim() || '✅'; H.t.cada = +$('#t-c').value; H.t.cu = $('#t-cu').checked; }
}
const elegir = (t, ps, a, d) => hoja(`${titulo(t)}<div class="list">${ps.map(p => `<button class="item" data-a="${a}" data-p="${esc(p.id)}" ${d}>${camiseta(p)}<span class="tn">${esc(p.n)}</span></button>`).join('')}</div><button class="btn wide" data-a="cerrar">Cancelar</button>`);
function hInvitar(id) {
  const p = P(id), c = S.codigos[id];
  hoja(`${titulo(id === S.yo ? 'Tu código' : `Invitar a ${esc(p.n)}`)}<p class="soft">${id === S.yo ? 'Guárdalo: sirve para entrar desde otro móvil o si borras la app.' : `${esc(p.n)} abre el enlace en su móvil y ya está dentro. Si no tiene móvil, puedes marcar tú sus tareas.`}</p>
   <div class="row sp"><span class="code">${verCodigo(c)}</span><button class="btn sm" data-a="copiar" data-c="${verCodigo(c)}">Copiar</button></div>
   <button class="btn main wide" data-a="compartir" data-p="${esc(id)}">${navigator.share ? 'Mandar enlace' : 'Copiar enlace'}</button>
   ${id === S.yo ? '' : `<button class="link" data-a="codigo" data-p="${esc(id)}">Cambiar el código (el anterior deja de valer)</button>`}<button class="btn wide" data-a="cerrar">Cerrar</button>`);
}

// ───────────── Avisos ─────────────
const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function avisosHtml() {
  const on = leerLS('-avisos') === codigo && window.Notification?.permission === 'granted';
  if (on) return '<div class="row sp"><span>Avisos activados</span><button class="btn sm" data-a="avisos" data-ok="">Quitar</button></div>';
  if (!pushOk()) return `<p class="soft">${/iPhone|iPad/.test(navigator.userAgent) ? 'Para recibir avisos en iPhone, añade la app a la pantalla de inicio y ábrela desde ahí.' : 'Este navegador no permite avisos.'}</p>`;
  if (Notification.permission === 'denied') return '<p class="soft">Los avisos están bloqueados en los ajustes del móvil.</p>';
  return `<div class="row sp"><span>Avisos<br><span class="soft">A las 20:00 si te falta algo, y cuando haya novedades</span></span><button class="btn sm main" data-a="avisos" data-ok="1">Activar</button></div>`;
}
async function avisos(on) {
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!on) { if (sub) { await pedir({ accion: 'avisos', activar: false, sub: sub.toJSON() }); await sub.unsubscribe(); } ponerLS('-avisos', null); toast('Avisos quitados'); }
    else {
      if (await Notification.requestPermission() !== 'granted') throw new Error('No has dado permiso para los avisos');
      const { publicKey } = await (await fetch(SERVER + '/vapid')).json();
      const k = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
      sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k });
      await pedir({ accion: 'avisos', activar: true, sub: sub.toJSON() });
      ponerLS('-avisos', codigo); toast('Avisos activados');
    }
  } catch (e) { toast(e.message); }
  if (!sucio) pintar();
}

// ───────────── Acciones ─────────────
const tareaVacia = () => ({ id: 'x' + Math.random().toString(36).slice(2, 8), n: '', e: '✅', pt: 1, cada: 1, min: 9, max: 120, cu: false, quien: null, on: true });
async function anadirTarea(t) {
  enCurso++;
  try {
    for (let i = 0; ; i++) {
      const c = config(); c.tareas.push(t);
      try { guardarEstado(await pedir({ accion: 'config', v: c.v, config: c })); break; }
      catch (e) { if (e.status !== 409 || i) throw e; guardarEstado(await pedir()); } // otro padre guardó antes: se añade a lo suyo
    }
    const d = S.plan.filter(x => x.t.split('@')[0] === t.id && x.f >= S.hoy).map(x => x.f).sort()[0];
    toast(d ? `Añadida. Toca ${d === S.hoy ? 'hoy' : d === mas(S.hoy, 1) ? 'mañana' : 'el ' + fechaTxt(d, { weekday: 'long' })}.` : 'Añadida');
  } catch (e) { toast(e.message); }
  finally { enCurso--; pintar(); }
}
function tocado() { if (paso >= 0) ponerLS('-borrador', C); else { sucio = true; const g = $('#guardar'); if (g) g.hidden = false; } }
async function copiar(t) { try { await navigator.clipboard.writeText(t); toast('Copiado'); } catch { toast('No se ha podido copiar. Mantén pulsado el texto para copiarlo.'); } }
const A = {
  empezar, reintentar: cargar, cerrar,
  ir: d => { if (sucio && d.v !== 'casa') { toast('Guarda o descarta los cambios primero'); return; } vista = d.v; if (d.v !== 'casa') C = null; pintar(); scrollTo(0, 0); cargar(); },
  dia: d => { const f = +d.n ? mas(fecha || S.hoy, +d.n) : S.hoy; fecha = f === S.hoy ? null : f; pintar(); },
  marcar: d => {
    const r = S.plan.find(x => x.f === d.f && x.t === d.t), h = !r.s;
    r.s = h ? S.confirmar && !yo().org ? 'espera' : 'hecha' : ''; pintar();
    hacer({ accion: 'marcar', fecha: d.f, tarea: d.t, hecho: h });
  },
  confirmar: d => hacer(d.x ? { accion: 'extra-confirmar', id: d.x, ok: !!d.ok } : { accion: 'confirmar', fecha: d.f, tarea: d.t, ok: !!d.ok }, d.ok ? 'Confirmada' : 'Vuelve a estar pendiente'),
  asignar: d => elegir(`¿Quién hace «${esc(T(d.t).n.toLowerCase())}»?`, S.personas, 'asignar-ok', `data-f="${d.f}" data-t="${esc(d.t)}"`),
  'asignar-ok': d => { cerrar(); hacer({ accion: 'asignar', fecha: d.f, tarea: d.t, persona: d.p }, `Ahora la hace ${P(d.p).n}`); },
  pagar: d => hacer({ accion: 'pagar', semana: d.s, persona: d.p, pagada: !!d.ok }, d.ok ? 'Marcada como pagada' : 'Vuelve a estar pendiente'),
  'extra-nueva': () => hoja(`${titulo('Tarea extra')}<label class="f">¿Qué hay que hacer?<input type="text" id="x-n" maxlength="60" placeholder="Lavar el coche"></label><label class="f">¿Cuánto se paga? (€)<input type="number" id="x-e" inputmode="decimal" min="0" step="0.5" value="3"></label>${pie('extra-ok')}`),
  'extra-ok': () => { const n = $('#x-n').value.trim(), e = +$('#x-e').value; if (!n || !(e > 0)) { toast('Escribe la tarea y cuánto se paga'); return; } cerrar(); hacer({ accion: 'extra-crear', n, euros: e }, 'Tarea extra añadida'); },
  'extra-borrar': d => hacer({ accion: 'extra-borrar', id: d.x }, 'Quitada'),
  'extra-hecha': d => yo().org ? elegir('¿Quién la ha hecho?', S.personas, 'extra-quien', `data-x="${esc(d.x)}"`) : hacer({ accion: 'extra-hecha', id: d.x }, S.confirmar ? 'Falta que te la confirmen' : '¡Hecha!'),
  'extra-quien': d => { cerrar(); hacer({ accion: 'extra-hecha', id: d.x, persona: d.p }, 'Apuntada'); },
  invitar: d => hInvitar(d.p),
  copiar: d => copiar(d.c),
  compartir: async d => { const u = enlace(S.codigos[d.p]), text = d.p === S.yo ? 'Mi enlace de Team House' : `${P(d.p).n}, este es tu enlace para entrar en Team House (${S.nombre}). Es solo tuyo:`; if (navigator.share) try { await navigator.share({ text, url: u }); return; } catch (e) { if (e.name === 'AbortError') return; } copiar(u); },
  codigo: async d => { cerrar(); if (await hacer({ accion: 'codigo', persona: d.p }, 'Código cambiado. Mándale el nuevo enlace.')) hInvitar(d.p); },
  instalada: () => { ponerLS('-instalada', 1); pintar(); },
  avisos: d => avisos(!!d.ok),
  'sin-avisos': () => { ponerLS('-sin-avisos', 1); pintar(); toast('Puedes activarlos cuando quieras desde ' + (yo().org ? 'Casa' : 'Yo')); },
  salir: () => hoja(`${titulo('¿Salir en este móvil?')}<p>Para volver a entrar necesitarás tu código: <span class="code">${verCodigo(codigo)}</span></p><div class="row"><button class="btn grow" data-a="cerrar">Cancelar</button><button class="btn main grow" data-a="salir-ok">Salir</button></div>`),
  'salir-ok': async () => { cerrar(); if (leerLS('-avisos')) await avisos(false); salir(); },
  'entrar-otro': async d => { cerrar(); if (leerLS('-avisos')) await avisos(false); entrar(d.c); },
  'borrar-casa': () => hoja(`${titulo('Borrar la casa')}<p>Se borran las personas, las tareas y las pagas de todos. No se puede deshacer.</p><label class="f">Escribe «${esc(S.nombre)}» para confirmarlo<input type="text" id="b-n" autocomplete="off"></label><div class="row"><button class="btn grow" data-a="cerrar">Cancelar</button><button class="btn danger grow" data-a="borrar-ok">Borrar todo</button></div>`),
  'borrar-ok': async () => { try { await pedir({ accion: 'borrar-casa', nombre: $('#b-n').value }); cerrar(); salir(); toast('Casa borrada'); } catch (e) { toast(e.message); } },
  // Configuración
  num: d => { C.casa[d.k] = Math.min(+d.max, Math.max(+d.min, C.casa[d.k] + +d.n)); ajustarTareas(); tocado(); pintar(); },
  chip: d => {
    if (d.k === 'modo') { C.paga.modo = d.v; tocado(); pintar(); return; }
    leerHoja();
    if (d.k === 'libra') H.p.libra = H.p.libra.includes(+d.v) ? H.p.libra.filter(x => x !== +d.v) : [...H.p.libra, +d.v];
    if (d.k === 'carga') H.p.carga = +d.v;
    if (d.k === 'pt') H.t.pt = +d.v;
    if (d.k === 'quien') { const q = quienes(H.t).map(p => p.id), n = q.includes(d.v) ? q.filter(x => x !== d.v) : [...q, d.v]; if (!n.length) { toast('Tiene que poder hacerla alguien'); return; } H.t.quien = n; }
    H.p ? hPersona() : hTarea();
  },
  'ed-persona': d => { H = { i: +d.i, auto: +d.i < 0, p: +d.i < 0 ? nueva(C.personas.length) : copia(C.personas[d.i]) }; hPersona(); if (!H.p.n) $('#p-n').focus(); },
  'ok-persona': () => {
    leerHoja(); const { p, i } = H;
    if (!p.n) { toast('Escribe el nombre'); return; }
    if (!(p.edad >= 1 && p.edad <= 110)) { toast('Escribe la edad'); return; }
    if (C.personas.some((x, j) => j !== i && x.n.toLowerCase() === p.n.toLowerCase())) { toast('Ya hay alguien con ese nombre. Añade una inicial.'); return; }
    if (i < 0 || C.personas[i].edad === '') { p.paga = p.edad < 9 ? 'estrellas' : p.edad < 18 ? 'euros' : 'no'; p.euros = pagaSugerida(p.edad); }
    i < 0 ? C.personas.push(p) : C.personas[i] = p;
    cerrar(); tocado(); pintar();
  },
  'quitar-persona': () => { if (paso >= 0) return A['quitar-ya'](); const p = C.personas[H.i], i = H.i; hoja(`${titulo(`Quitar a ${esc(p.n) || 'esta persona'}`)}<p>Al guardar los cambios se borran su nombre, su edad, su código, sus pagas y sus tareas pendientes. No se puede deshacer.</p><p class="soft">Si le debes alguna paga, apúntala antes.</p><div class="row"><button class="btn" data-a="cerrar">Cancelar</button><button class="btn danger grow" data-a="quitar-ya">Quitar</button></div>`); H = { i }; },
  'quitar-ya': () => { const [p] = C.personas.splice(H.i, 1); for (const t of C.tareas) if (t.quien) { t.quien = t.quien.filter(x => x !== p.id); if (!t.quien.length) t.quien = null; } cerrar(); tocado(); pintar(); },
  'ed-tarea': d => { H = { i: +d.i, t: +d.i < 0 ? tareaVacia() : copia(C.tareas[d.i]) }; hTarea(); },
  // Desde la pantalla principal se guarda al momento, sin pasar por los ajustes.
  'tarea-nueva': () => { C = config(); H = { i: -1, t: tareaVacia(), ya: true }; hTarea(); $('#t-n').focus(); },
  'ok-tarea': () => { leerHoja(); if (!H.t.n) { toast('Escribe el nombre de la tarea'); return; } if (H.ya) { const t = H.t; cerrar(); anadirTarea(t); return; } if (H.i < 0) C.tareas.push(H.t); else C.tareas[H.i] = { ...H.t }; cerrar(); tocado(); pintar(); },
  'quitar-tarea': () => { C.tareas.splice(H.i, 1); cerrar(); tocado(); pintar(); },
  paso: async (d, b) => {
    const n = +d.n;
    if (n > 0) {
      if (paso === 1) {
        const x = C.personas.findIndex(p => !p.n || !p.edad);
        if (x >= 0) { A['ed-persona']({ i: x }); return; }
      }
      if (paso === 0 || paso === 1) ajustarTareas();
      if (paso === 3) {
        b.disabled = true; b.textContent = 'Creando…';
        try {
          const r = await pedir({ accion: 'crear', yo: 0, config: { ...C, nombre: C.nombre.trim() || 'Mi casa' } }, null);
          const { codigo: c, ...e } = r;
          codigo = c; ponerLS('-codigo', c); ponerLS('-borrador', null); guardarEstado(e); C = null; paso = -1; vista = S.personas.length > 1 ? 'casa' : 'hoy'; pintar(); scrollTo(0, 0);
          toast(S.personas.length > 1 ? '¡Casa creada! Ahora invita a los demás.' : '¡Casa creada!');
        } catch (e) { toast(e.message); b.disabled = false; b.textContent = 'Crear la casa'; }
        return;
      }
    }
    paso += n; ponerLS('-borrador', C); if (paso < 0) C = null; pintar(); scrollTo(0, 0);
  },
  descartar: () => { C = null; sucio = false; pintar(); cargar(); },
  guardar: async (d, b) => {
    b.disabled = true; enCurso++;
    try { guardarEstado(await pedir({ accion: 'config', v: C.v, config: C })); C = null; sucio = false; toast('Cambios guardados'); }
    catch (e) { toast(e.message); if (e.status === 409) { try { guardarEstado(await pedir()); } catch {} C = null; sucio = false; } }
    finally { enCurso--; pintar(); }
  },
};
document.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b && A[b.dataset.a]) { e.preventDefault(); A[b.dataset.a](b.dataset, b); } });
document.addEventListener('submit', e => { e.preventDefault(); if (e.target.dataset.f === 'entrar') entrar($('#cod').value); });
function cambio(e) {
  const i = e.target, k = i.dataset.k;
  if (i.type === 'checkbox' && i.dataset.t) { C.tareas[i.dataset.t].on = i.checked; tocado(); pintar(); return; }
  if (!k || !C) return;
  const r = k.split('.'), u = r.pop(), o = r.reduce((x, y) => x[y], C);
  o[u] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? Math.max(0, +i.value || 0) : i.tagName === 'SELECT' && u !== 'paga' ? +i.value : i.value;
  if (k.startsWith('casa.')) ajustarTareas();
  if (u === 'paga' && i.value === 'euros' && !o.euros) o.euros = pagaSugerida(o.edad);
  tocado();
  if (e.type === 'change' && i.type !== 'text' && i.type !== 'number') pintar();
}
document.addEventListener('input', e => {
  if (e.target.id === 'p-o' && H) H.auto = false;
  if (e.target.id === 'p-e' && H?.auto && $('#p-o')) $('#p-o').checked = +e.target.value >= 25;
  if (e.target.type === 'text' || e.target.type === 'number') cambio(e); });
document.addEventListener('change', e => { if (e.target.type !== 'text' && e.target.type !== 'number') cambio(e); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('dialog input')) { e.preventDefault(); $('#hoja .main')?.click(); } });
$('#hoja').addEventListener('close', () => { H = null; });

// ───────────── Arranque ─────────────
function porEnlace() {
  const m = location.hash.match(/^#c=([a-z0-9-]+)/i);
  if (m) {
    history.replaceState(null, '', location.pathname);
    const c = m[1].toLowerCase().replace(/-/g, '');
    if (S && codigo !== c) hoja(`${titulo('¿Entrar con este enlace?')}<p>En este móvil ya está ${esc(yo().n)}, de ${esc(S.nombre)}. Si sigues, entrará otra persona en su lugar.</p><div class="row"><button class="btn grow" data-a="cerrar">Seguir como ${esc(yo().n)}</button><button class="btn main grow" data-a="entrar-otro" data-c="${esc(c)}">Entrar</button></div>`);
    else if (codigo !== c) entrar(c);
    return;
  }
  if (location.hash === '#paga' && S) { vista = 'paga'; history.replaceState(null, '', location.pathname); pintar(); }
}
addEventListener('hashchange', porEnlace);
pintar(); porEnlace(); cargar();
document.addEventListener('visibilitychange', () => { if (!document.hidden) cargar(); });
setInterval(() => { if (!document.hidden) cargar(); }, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
