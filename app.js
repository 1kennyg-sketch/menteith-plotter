'use strict';
const $ = id => document.getElementById(id);
const LAKE = [56.1744, -4.2921];
const KINDS = { catch: '🐟', spot: '⭐', hazard: '⚠️', base: '⚓', depth: '📏', mob: '🆘' };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem('mp.' + k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem('mp.' + k, JSON.stringify(v)); } catch { say('Storage is full or blocked. Export a backup.'); } };

const S = {
  marks: load('marks', []), trips: load('trips', []), route: load('route', []), zones: load('zones', []),
  cur: load('cur', null), dunit: load('dunit', 'm'), unit: load('unit', 'mph'), night: load('night', false)
};
let pos = null, follow = load('follow', true), target = null, mode = null, draft = [], fixes = [], inZone = false, drift = 0, wake = null, wind = null, audio = null;

/* ---------- maths ---------- */
const rad = d => d * Math.PI / 180, deg = r => (r * 180 / Math.PI + 360) % 360;
const metres = (a, b) => L.latLng(a).distanceTo(b);
const bearing = (a, b) => {
  const [p, q, dl] = [rad(a[0]), rad(b[0]), rad(b[1] - a[1])];
  return deg(Math.atan2(Math.sin(dl) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(dl)));
};
const project = (a, brg, m) => [a[0] + m * Math.cos(rad(brg)) / 111320, a[1] + m * Math.sin(rad(brg)) / (111320 * Math.cos(rad(a[0])))];
const compass = d => ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'][Math.round(d / 22.5) % 16];
const fmtM = m => m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(2) + ' km';
const speed = ms => (ms * { mph: 2.23694, kn: 1.94384, 'km/h': 3.6 }[S.unit]).toFixed(1);
const inside = (p, poly) => poly.reduce((c, a, i) => {
  const b = poly[(i + poly.length - 1) % poly.length];
  return (a[0] > p[0]) !== (b[0] > p[0]) && p[1] < (b[1] - a[1]) * (p[0] - a[0]) / (b[0] - a[0]) + a[1] ? !c : c;
}, false);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/* ---------- map ---------- */
const map = L.map('map', { zoomControl: false }).setView(LAKE, 14);
map.createPane('chart').style.zIndex = 250;
map.createPane('scan').style.zIndex = 300;
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', crossOrigin: true });
const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri', crossOrigin: true });
const chart = L.layerGroup().addTo(map);
osm.addTo(map);
L.control.layers({ Map: osm, Satellite: sat, 'Plain chart': L.layerGroup() }, { 'Lake outline': chart }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
const layers = L.layerGroup().addTo(map);
const me = L.marker(LAKE, { interactive: false, zIndexOffset: 1000 });
const acc = L.circle(LAKE, { radius: 0, weight: 1, interactive: false });

/* Lake outline and islands: fetched once from OpenStreetMap, then kept for offline use */
function rings(ways) {
  const out = [], left = ways.map(w => w.map(p => [p.lat, p.lon]));
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  while (left.length) {
    let r = left.shift(), grew = true;
    while (grew && !same(r[0], r.at(-1))) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const w = left[i], end = r.at(-1);
        if (same(w[0], end)) r = r.concat(w.slice(1));
        else if (same(w.at(-1), end)) r = r.concat(w.slice(0, -1).reverse());
        else continue;
        left.splice(i, 1); grew = true; break;
      }
    }
    out.push(r);
  }
  return out;
}
function drawLake(data) {
  chart.clearLayers();
  for (const e of data.elements) {
    const t = e.tags || {};
    if (t.natural === 'water') {
      const ways = e.type === 'relation' ? e.members.filter(m => m.geometry).map(m => m.geometry) : [e.geometry];
      L.polygon(rings(ways), { pane: 'chart', color: '#bfe6ff', weight: 2, fillColor: '#12577f', fillOpacity: map.hasLayer(osm) || map.hasLayer(sat) ? 0.05 : 1, interactive: false, className: 'lake' }).addTo(chart);
    } else if (e.geometry) {
      L.polyline(e.geometry.map(p => [p.lat, p.lon]), { pane: 'chart', color: '#ffb000', weight: 4, interactive: false }).addTo(chart);
    }
  }
}
map.on('baselayerchange', e => chart.eachLayer(l => l.options.className === 'lake' && l.setStyle({ fillOpacity: e.name === 'Plain chart' ? 1 : 0.05 })));
async function getLake() {
  const have = load('lake', null);
  if (have) return drawLake(have);
  const box = '(56.155,-4.325,56.195,-4.255)';
  const q = `[out:json][timeout:25];(relation["natural"="water"]["name"~"Menteith"]${box};way["natural"="water"]["name"~"Menteith"]${box};way["man_made"="pier"]${box};way["leisure"="slipway"]${box};);out geom;`;
  try {
    const r = await fetch('https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(q));
    const d = await r.json();
    if (!d.elements.some(e => e.tags?.natural === 'water')) throw 0;
    save('lake', d); drawLake(d);
  } catch { say('Lake outline not downloaded yet. Open the app again with signal.'); }
}

/* ---------- messages, alarms ---------- */
let msgT;
function say(t, ms = 4000) { const m = $('msg'); m.textContent = t; m.hidden = false; clearTimeout(msgT); msgT = setTimeout(() => m.hidden = true, ms); }
function beep() {
  navigator.vibrate?.([300, 150, 300]);
  if (!audio) return;
  for (let i = 0; i < 3; i++) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 1200; g.gain.value = 0.3; o.connect(g); g.connect(audio.destination);
    o.start(audio.currentTime + i * 0.35); o.stop(audio.currentTime + i * 0.35 + 0.2);
  }
}
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch {} }
addEventListener('pointerdown', () => { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); if (!wake || wake.released) keepAwake(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });

/* ---------- depths ---------- */
const depthM = m => parseFloat(String(m.name).replace(',', '.')) * (/ft/i.test(m.name) ? 0.3048 : 1);
const depthColour = d => !(d >= 0) ? '#888' : d < 2 ? '#ff3b30' : d < 4 ? '#ff9500' : d < 7 ? '#ffe600' : d < 12 ? '#34c759' : '#3aa0ff';
function depthSheet(at) {
  sheet(`<h2>Depth here (${S.dunit})</h2><input id="dv" inputmode="decimal" placeholder="e.g. 4.5" autocomplete="off">
    <div class="g"><button data-a="ok">Save depth</button><button data-a="unit">Use ${S.dunit === 'm' ? 'feet' : 'metres'}</button></div>`, {
    ok: () => {
      const v = parseFloat($('dv').value.replace(',', '.'));
      if (!(v >= 0 && v < 100)) return say('Type the depth as a number');
      S.marks.push({ ll: at, kind: 'depth', name: `${v} ${S.dunit}`, t: Date.now() });
      save('marks', S.marks); close(); redraw(); say(`Saved ${v} ${S.dunit}`, 2000);
    },
    unit: () => { S.dunit = S.dunit === 'm' ? 'ft' : 'm'; save('dunit', S.dunit); depthSheet(at); }
  });
  $('dv').focus();
  $('dv').onkeydown = e => e.key === 'Enter' && $('sheet').querySelector('[data-a=ok]').click();
}

/* ---------- drawing ---------- */
const pin = (ll, emoji) => L.marker(ll, { icon: L.divIcon({ html: emoji, className: 'pin', iconSize: [28, 28] }) });
function redraw() {
  layers.clearLayers();
  for (const z of S.zones) L.polygon(z, { color: '#ff3b30', fillOpacity: 0.2, interactive: false }).addTo(layers);
  if (S.cur) L.polyline(S.cur.pts.map(p => [p[0], p[1]]), { color: '#ffb000', weight: 4 }).addTo(layers);
  for (const t of S.trips) if (t.show) L.polyline(t.pts.map(p => [p[0], p[1]]), { color: '#d36bff', weight: 3 }).addTo(layers);
  if (S.route.length) {
    L.polyline(S.route, { color: '#00e5ff', weight: 3, dashArray: '8 6' }).addTo(layers);
    S.route.forEach((p, i) => L.circleMarker(p, { radius: 7, color: '#00e5ff' }).bindTooltip(String(i + 1), { permanent: true, className: 'lbl' }).addTo(layers));
  }
  for (const m of S.marks) {
    const depth = m.kind === 'depth';
    const k = (depth ? L.circleMarker(m.ll, { radius: 6, color: '#000', weight: 1, fillColor: depthColour(depthM(m)), fillOpacity: 1, bubblingMouseEvents: false }) : pin(m.ll, KINDS[m.kind]))
      .on('click', () => mode ? tap({ latlng: k.getLatLng() }) : markSheet(m)).addTo(layers);
    if (depth && map.getZoom() >= 14) k.bindTooltip(esc(m.name), { permanent: true, direction: 'bottom', className: 'lbl' });
  }
  if (draft.length) L.polyline(draft, { color: '#fff', dashArray: '4' }).addTo(layers);
  if (target && pos) L.polyline([pos.ll, target.ll], { color: '#ffb000', dashArray: '2 8' }).addTo(layers);
  const d = driftNow();
  if (drift && d && pos) {
    const end = project(pos.ll, d.dir, d.ms * drift * 60);
    L.polyline([pos.ll, end], { color: '#7CFC00', weight: 3 }).addTo(layers);
    L.circleMarker(end, { radius: 6, color: '#7CFC00' }).bindTooltip(drift + ' min', { permanent: true, className: 'lbl' }).addTo(layers);
  }
}

/* ---------- GPS ---------- */
function driftNow() {
  if (fixes.length < 2) return null;
  const a = fixes[0], b = fixes.at(-1), s = (b.t - a.t) / 1000, m = metres(a.ll, b.ll);
  return s < 20 || m < 3 ? null : { ms: m / s, dir: bearing(a.ll, b.ll) };
}
function onFix(g) {
  const c = g.coords, ll = [c.latitude, c.longitude], t = g.timestamp || Date.now();
  if (c.accuracy > 60) { $('wx').textContent = `Weak GPS: ±${Math.round(c.accuracy)} m`; return; }
  const prev = pos;
  let ms = c.speed, hd = c.heading;
  if (ms == null) ms = prev ? metres(prev.ll, ll) / Math.max((t - prev.t) / 1000, 1) : 0;
  if (hd == null || Number.isNaN(hd)) hd = prev && metres(prev.ll, ll) > 2 ? bearing(prev.ll, ll) : prev?.hd ?? 0;
  pos = { ll, t, ms, hd };
  fixes = fixes.filter(f => t - f.t < 90000).concat(pos);
  $('sog').textContent = speed(ms);
  $('cog').textContent = ms > 0.2 ? Math.round(hd) % 360 + '°' + compass(hd) : '--';
  me.setLatLng(ll).setIcon(L.divIcon({ className: '', iconSize: [34, 34], html: `<svg width="34" height="34" viewBox="-17 -17 34 34" style="transform:rotate(${hd}deg)"><path d="M0-15 10 12 0 6-10 12Z" fill="#ffb000" stroke="#000" stroke-width="2"/></svg>` })).addTo(map);
  acc.setLatLng(ll).setRadius(c.accuracy).addTo(map);
  if (follow) map.panTo(ll, { animate: false });
  if (S.cur) {
    const last = S.cur.pts.at(-1), step = last ? metres([last[0], last[1]], ll) : 0;
    if (!last || (step > Math.max(4, c.accuracy / 3))) {
      S.cur.dist += step; S.cur.max = Math.max(S.cur.max, ms); S.cur.pts.push([ll[0], ll[1], t]); save('cur', S.cur);
    }
  }
  const hit = S.zones.some(z => inside(ll, z));
  if (hit && !inZone) { say('Entering a keep-out zone', 6000); beep(); }
  inZone = hit;
  navUpdate(); redraw(); tick();
  if (!wind) getWind();
}
function navUpdate() {
  const n = $('nav');
  if (target && pos && target.route != null && metres(pos.ll, target.ll) < 20) {
    beep();
    const i = target.route + 1;
    target = S.route[i] ? { ll: S.route[i], name: 'Point ' + (i + 1), route: i } : null;
    say(target ? 'Next point' : 'Route finished');
  }
  const d = driftNow();
  let text = '';
  if (target && pos) {
    const m = metres(pos.ll, target.ll), eta = pos.ms > 0.3 ? `, ${Math.ceil(m / pos.ms / 60)} min` : '';
    text = `➤ ${target.name}: ${fmtM(m)} at ${Math.round(bearing(pos.ll, target.ll))}°${eta} (tap to stop)`;
  } else if (drift) text = d ? `Drift ${speed(d.ms)} ${S.unit} towards ${compass(d.dir)}` : 'Measuring drift… cut the engine';
  n.textContent = text; n.hidden = !text; map.invalidateSize();
}
$('nav').onclick = () => { target = null; navUpdate(); redraw(); };
function tick() {
  const t = S.cur ? (Date.now() - S.cur.start) / 1000 : 0;
  $('time').textContent = `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}`;
  $('dist').textContent = ((S.cur?.dist || 0) / 1000).toFixed(2);
  $('sogU').textContent = 'SPEED ' + S.unit;
}

/* ---------- wind, pressure, sunset (Open-Meteo) ---------- */
let windAt = 0;
async function getWind() {
  if (Date.now() - windAt < 60000) return;
  windAt = Date.now();
  try {
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${LAKE[0]}&longitude=${LAKE[1]}&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl&hourly=pressure_msl&daily=sunrise,sunset&wind_speed_unit=mph&timezone=Europe%2FLondon&past_days=1&forecast_days=1`;
    const d = await (await fetch(u)).json(), c = d.current;
    const hour = d.hourly.time.findIndex(x => x.slice(0, 13) === c.time.slice(0, 13));
    const dp = c.pressure_msl - d.hourly.pressure_msl[Math.max(hour - 3, 0)];
    wind = { dir: c.wind_direction_10m };
    $('wx').textContent = `Wind ${compass(c.wind_direction_10m)} ${Math.round(c.wind_speed_10m)} mph, gusts ${Math.round(c.wind_gusts_10m)} · ${Math.round(c.temperature_2m)}°C · ${Math.round(c.pressure_msl)} hPa ${dp > 1 ? '↑' : dp < -1 ? '↓' : '→'} · sunset ${d.daily.sunset.at(-1).slice(11)}`;
  } catch { $('wx').textContent = 'Wind unavailable (no signal)'; }
}
setInterval(getWind, 900000);
setInterval(tick, 10000);

/* ---------- panels ---------- */
function sheet(html, actions = {}) {
  const s = $('sheet');
  s.innerHTML = html + '<div class="g"><button data-a="close">Close</button></div>';
  s.hidden = false; s.scrollTop = 0;
  s.onclick = e => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'close') s.hidden = true; else actions[b.dataset.a]?.(b.dataset.i);
  };
}
const close = () => $('sheet').hidden = true;

function markSheet(m, fresh) {
  const opt = Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${k === m.kind ? 'selected' : ''}>${v} ${{ catch: 'Catch', spot: 'Good spot', hazard: 'Hazard', base: 'Base / jetty', depth: 'Depth', mob: 'Man overboard' }[k]}</option>`).join('');
  sheet(`<h2>${fresh ? 'New mark' : 'Mark'}</h2><select id="mk">${opt}</select>
    <input id="mn" placeholder="Name, fly, weight or depth" value="${esc(m.name)}">
    <div>${new Date(m.t).toLocaleString('en-GB')}${pos ? ' · ' + fmtM(metres(pos.ll, m.ll)) + ' away' : ''}</div>
    <div class="g"><button data-a="ok">Save</button><button data-a="go">Navigate here</button><button data-a="del">Delete</button></div>`, {
    ok: () => { const kind = $('mk').value; let name = $('mn').value.trim(); if (kind === 'depth' && /^\d+([.,]\d+)?$/.test(name)) name += ' ' + S.dunit; Object.assign(m, { kind, name }); if (fresh) S.marks.push(m); save('marks', S.marks); close(); redraw(); },
    go: () => { target = { ll: m.ll, name: m.name || 'Mark' }; close(); navUpdate(); redraw(); },
    del: () => { if (!fresh && !confirm('Delete this mark?')) return; S.marks = S.marks.filter(x => x !== m); save('marks', S.marks); close(); redraw(); }
  });
}
const newMark = (ll, kind = 'catch') => markSheet({ ll, kind, name: '', t: Date.now() }, true);

/* tap-on-map tools */
function setMode(m, hint) {
  mode = m; draft = []; setFollow(false); close();
  $('menu').textContent = m ? 'Done' : 'Menu'; $('menu').classList.toggle('on', !!m);
  if (hint) say(hint, 6000);
  redraw();
}
function finishMode() {
  if (mode === 'route' && draft.length) { S.route = draft; save('route', S.route); }
  if (mode === 'zone' && draft.length > 2) { S.zones.push(draft); save('zones', S.zones); }
  setMode(null); $('msg').hidden = true;
}
function tap(e) {
  const p = [e.latlng.lat, e.latlng.lng];
  if (mode === 'align') return alignTap(p);
  if (mode === 'mark') { setMode(null); return newMark(p); }
  if (!mode) return;
  draft.push(p);
  if (mode === 'measure' || mode === 'route') {
    const total = draft.slice(1).reduce((s, q, i) => s + metres(draft[i], q), 0);
    if (draft.length > 1) say(`${fmtM(total)}, last leg ${Math.round(bearing(draft.at(-2), p))}°`, 8000);
  }
  redraw();
}
map.on('click', tap);
map.on('zoomend', redraw);
map.on('contextmenu', e => { if (!mode) newMark([e.latlng.lat, e.latlng.lng], 'spot'); });
map.on('dragstart', () => setFollow(false));
function setFollow(v) {
  follow = v; save('follow', v);
  $('follow').classList.toggle('on', v); $('follow').textContent = v ? 'Follow on' : 'Follow off';
}

/* your own depth chart: a scanned map, lined up by two matching points */
let scan = null, align = null;
function db() {
  return new Promise((ok, no) => { const r = indexedDB.open('mp', 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => ok(r.result); r.onerror = no; });
}
async function scanStore(v) {
  const s = (await db()).transaction('f', 'readwrite').objectStore('f');
  return new Promise(ok => { const r = v === undefined ? s.get('scan') : s.put(v, 'scan'); r.onsuccess = () => ok(r.result); });
}
function showScan(d) {
  scan?.remove(); scan = null;
  if (d) scan = L.imageOverlay(d.url, d.bounds, { pane: 'scan', opacity: d.opacity ?? 0.6 }).addTo(map);
}
function startAlign(file) {
  const rd = new FileReader();
  rd.onload = () => {
    const img = new Image();
    img.onload = () => {
      /* place the picture on the map in its own pixel shape, then collect point pairs */
      const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const h = 0.026, w = h * c.width / c.height / Math.cos(rad(LAKE[0]));
      const bounds = [[LAKE[0] - h / 2, LAKE[1] - w / 2], [LAKE[0] + h / 2, LAKE[1] + w / 2]];
      const url = c.toDataURL('image/jpeg', 0.85);
      setMode('align', '1 of 4: tap a clear feature ON THE PICTURE (e.g. an island tip)');
      showScan({ url, bounds, opacity: 0.9 }); map.fitBounds(bounds);
      align = { url, bounds, p: [] };
    };
    img.src = rd.result;
  };
  rd.readAsDataURL(file);
}
function alignTap(p) {
  const a = align; a.p.push(p);
  const n = a.p.length;
  if (n === 1) { scan.setOpacity(0); return say('2 of 4: now tap the same feature on the real map', 8000); }
  if (n === 2) { scan.setOpacity(0.9); return say('3 of 4: tap a second feature on the picture, far from the first', 8000); }
  if (n === 3) { scan.setOpacity(0); return say('4 of 4: tap that second feature on the real map', 8000); }
  const [p1, m1, p2, m2] = a.p;
  if (Math.abs(p2[0] - p1[0]) < 0.002 || Math.abs(p2[1] - p1[1]) < 0.003) { scan.setOpacity(0.9); a.p = []; return say('Those points are too close. Pick two diagonally apart and start again.', 8000); }
  const fy = v => m1[0] + (v - p1[0]) * (m2[0] - m1[0]) / (p2[0] - p1[0]);
  const fx = v => m1[1] + (v - p1[1]) * (m2[1] - m1[1]) / (p2[1] - p1[1]);
  const [[s, w], [nn, e]] = a.bounds;
  const d = { url: a.url, bounds: [[fy(s), fx(w)], [fy(nn), fx(e)]], opacity: 0.6 };
  showScan(d); scanStore(d); setMode(null); say('Depth chart lined up');
}

/* files */
function download(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {});
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
}
function gpx() {
  const w = S.marks.map(m => `<wpt lat="${m.ll[0]}" lon="${m.ll[1]}"><name>${esc(m.name || m.kind)}</name><type>${m.kind}</type></wpt>`).join('');
  const t = [...S.trips, ...(S.cur ? [S.cur] : [])].map(t => `<trk><name>${new Date(t.start).toISOString()}</name><trkseg>${t.pts.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('')}</trkseg></trk>`).join('');
  download('menteith.gpx', `<?xml version="1.0"?><gpx version="1.1" creator="Menteith Plotter" xmlns="http://www.topografix.com/GPX/1/1">${w}${t}</gpx>`, 'application/gpx+xml');
}
async function restore(file) {
  try {
    const d = JSON.parse(await file.text());
    if (!Array.isArray(d.marks)) throw 0;
    const ll = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
    S.marks = d.marks.filter(m => ll(m.ll) && KINDS[m.kind]);
    S.trips = (d.trips || []).filter(t => Array.isArray(t.pts) && t.pts.every(ll));
    S.route = (d.route || []).filter(ll); S.zones = (d.zones || []).filter(z => Array.isArray(z) && z.every(ll));
    for (const k of ['marks', 'trips', 'route', 'zones']) save(k, S[k]);
    close(); redraw(); say('Backup restored');
  } catch { say('That is not a Menteith backup file'); }
}

function tripsSheet() {
  const rows = S.trips.map((t, i) => `<div class="row"><span>${new Date(t.start).toLocaleDateString('en-GB')} · ${(t.dist / 1000).toFixed(2)} km · ${Math.round((t.end - t.start) / 60000)} min · max ${speed(t.max)}</span><button data-a="show" data-i="${i}" class="${t.show ? 'on' : ''}">Show</button><button data-a="del" data-i="${i}">✕</button></div>`).join('');
  sheet('<h2>Trips</h2>' + (rows || 'No saved trips yet. Press Record when you set off.'), {
    show: i => { S.trips[i].show = !S.trips[i].show; save('trips', S.trips); redraw(); tripsSheet(); },
    del: i => { if (confirm('Delete this trip?')) { S.trips.splice(i, 1); save('trips', S.trips); redraw(); tripsSheet(); } }
  });
}

function menu() {
  sheet(`<h2>Menu</h2><div class="g">
   <button data-a="place">Mark on map</button><button data-a="drift">Drift: ${drift ? drift + ' min' : 'off'}</button>
   <button data-a="route">Plot route</button><button data-a="go">Follow route</button>
   <button data-a="measure">Measure</button><button data-a="zone">Draw keep-out zone</button>
   <button data-a="trips">Trips</button><button data-a="unit">Speed: ${S.unit}</button>
   <label class="file">Add depth chart<input type="file" id="fs" accept="image/*"></label><button data-a="fade">Chart strength</button>
   <button data-a="night">Night mode</button><button data-a="compass">Lake view</button>
   <button data-a="gpx">Export GPX</button><button data-a="backup">Back up</button>
   <label class="file">Restore backup<input type="file" id="fr" accept=".json,application/json"></label><button data-a="clear">Clear route/zones</button>
   </div>`, {
    place: () => setMode('mark', 'Tap the map where the mark goes'),
    drift: () => { drift = { 0: 5, 5: 10, 10: 15, 15: 0 }[drift]; navUpdate(); redraw(); menu(); },
    route: () => setMode('route', 'Tap each route point, then press Done'),
    go: () => { if (!S.route.length) return say('Plot a route first'); target = { ll: S.route[0], name: 'Point 1', route: 0 }; close(); navUpdate(); redraw(); },
    measure: () => setMode('measure', 'Tap points to measure, then press Done'),
    zone: () => setMode('zone', 'Tap round the area to avoid, then press Done'),
    trips: tripsSheet,
    unit: () => { S.unit = { mph: 'kn', kn: 'km/h', 'km/h': 'mph' }[S.unit]; save('unit', S.unit); tick(); menu(); },
    fade: () => { if (!scan) return say('No depth chart added yet'); const o = { 0.3: 0.6, 0.6: 0.9, 0.9: 0, 0: 0.3 }[scan.options.opacity] ?? 0.6; scan.setOpacity(o); scanStore().then(d => scanStore({ ...d, opacity: o })); },
    night: () => { S.night = !S.night; save('night', S.night); document.body.classList.toggle('night', S.night); },
    compass: () => { setFollow(false); map.setView(LAKE, 15); close(); },
    gpx,
    backup: () => download('menteith-backup.json', JSON.stringify({ marks: S.marks, trips: S.trips, route: S.route, zones: S.zones }), 'application/json'),
    clear: () => { if (confirm('Remove the route and all keep-out zones?')) { S.route = []; S.zones = []; target = null; save('route', []); save('zones', []); navUpdate(); redraw(); } }
  });
  $('fs').onchange = e => e.target.files[0] && startAlign(e.target.files[0]);
  $('fr').onchange = e => e.target.files[0] && restore(e.target.files[0]);
}

/* ---------- buttons ---------- */
$('menu').onclick = () => mode ? finishMode() : menu();
$('follow').onclick = () => { setFollow(!follow); if (follow && pos) map.setView(pos.ll, 16); };
$('mark').onclick = () => pos ? newMark(pos.ll) : say('No GPS fix yet. Use Menu, Mark on map.');
$('rec').onclick = () => {
  if (!S.cur) { S.cur = { start: Date.now(), pts: [], dist: 0, max: 0 }; say('Recording. Keep the app open with the screen on.'); }
  else {
    if (!confirm('Stop and save this trip?')) return;
    if (S.cur.pts.length > 1) S.trips.unshift({ ...S.cur, end: Date.now(), show: false });
    S.cur = null; save('trips', S.trips);
  }
  save('cur', S.cur); recBtn(); tick(); redraw();
};
const recBtn = () => { $('rec').classList.toggle('on', !!S.cur); $('rec').textContent = S.cur ? 'Stop' : 'Record'; };
$('depth').onclick = () => pos ? depthSheet(pos.ll) : say('No GPS fix yet. Use Menu, Mark on map.');
$('mob').onclick = () => {
  if (!pos) return say('No GPS fix. Call 999 and ask for the emergency services.', 8000);
  const m = { ll: pos.ll, kind: 'mob', name: 'Man overboard', t: Date.now() };
  S.marks.push(m); save('marks', S.marks); target = { ll: m.ll, name: 'MOB' }; setFollow(true); map.setView(m.ll, 16); beep(); navUpdate(); redraw();
  say('Position marked. Shout for help. Emergency: 999', 8000);
};

/* ---------- start ---------- */
document.body.classList.toggle('night', S.night);
setFollow(follow); recBtn(); tick(); redraw(); getLake(); getWind();
scanStore().then(showScan).catch(() => {});
if (navigator.geolocation) navigator.geolocation.watchPosition(onFix, e => { if (e.code === 1) $('wx').textContent = 'Location is blocked. Allow it in your phone settings.'; else if (!pos) $('wx').textContent = 'Searching for GPS…'; }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
else say('This browser has no GPS support');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
