(function () {
'use strict';
var $ = function (id) { return document.getElementById(id); };
var TZ = 'Europe/Kyiv';
var data = null;
var sorts = { active: { k: 'daysOnMarket', dir: -1 }, sold: { k: 'closedAt', dir: -1 } };
var expanded = {};
var curSid = null; // selected search tab; the hash #s=<name> picks it
var marks = {};     // marks.json: { <listing id>: { mark: 'like'|'strike', note, at } }
var TOKEN_KEY = 'autoria.ghToken';

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function fmtNum(n) { return n == null ? '—' : Math.round(n).toLocaleString('uk-UA').replace(/ /g, ' '); }
function fmtDT(iso) {
  try { return new Date(iso).toLocaleString('uk-UA', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }); } catch (e) { return iso; }
}
function fmtD(iso) {
  try { return new Date(iso).toLocaleDateString('uk-UA', { timeZone: TZ }); } catch (e) { return iso; }
}
function median(a) {
  if (!a.length) return null;
  var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function avg(a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null; }
function uniq(a) { return a.filter(function (v, i) { return v != null && a.indexOf(v) === i; }).sort(); }
function setOptions(sel, items, allLabel, keep) {
  var cur = keep ? sel.value : '';
  sel.innerHTML = '<option value="">' + allLabel + '</option>' + items.map(function (i) {
    return '<option value="' + esc(i.v) + '">' + esc(i.t) + '</option>';
  }).join('');
  if (items.some(function (i) { return String(i.v) === cur; })) sel.value = cur;
}
function num(id) { var v = $(id).value; return v === '' ? null : Number(v); }
function inSearch(item) { return curSid == null || item.searchIds.indexOf(curSid) >= 0; }

var SYM = { USD: '$', UAH: '₴', EUR: '€' };
function money(v, cur) {
  var c = cur || 'USD';
  return c === 'USD' ? '$' + fmtNum(v) : fmtNum(v) + ' ' + (SYM[c] || c);
}
// Seller-currency change (first vs current); USD fallback for legacy rows without currency.
function delta(l) {
  if (l.price == null || l.firstPrice == null) return null;
  return l.price - l.firstPrice;
}
function deltaPct(l) {
  var d = delta(l);
  return d == null || !l.firstPrice ? null : d / l.firstPrice * 100;
}
function deltaHtml(l) {
  var d = delta(l);
  if (d == null) return '<span class="flat">—</span>';
  if (d === 0) return '<span class="flat">без змін</span>';
  var pct = deltaPct(l) || 0;
  var sign = d < 0 ? '−' : '+';
  return '<span class="' + (d < 0 ? 'down' : 'up') + '">' + sign + money(Math.abs(d), l.currency) + ' (' + sign + Math.abs(pct).toFixed(1).replace('.', ',') + '%)</span>';
}

function filtered() {
  var brand = $('f-brand').value, model = $('f-model').value;
  var yf = num('f-yfrom'), yt = num('f-yto'), pf = num('f-pfrom'), pt = num('f-pto');
  var q = $('f-text').value.trim().toLowerCase();
  return data.active.filter(function (l) {
    if (!inSearch(l)) return false;
    if (brand && l.brand !== brand) return false;
    if (model && l.model !== model) return false;
    if (yf != null && (l.year == null || l.year < yf)) return false;
    if (yt != null && (l.year == null || l.year > yt)) return false;
    if (pf != null && (l.priceUsd == null || l.priceUsd < pf)) return false;
    if (pt != null && (l.priceUsd == null || l.priceUsd > pt)) return false;
    if (!markFilter(l, $('f-mark').value)) return false;
    if (q && haystack(l).indexOf(q) < 0) return false;
    return true;
  });
}
function sortVal(l, k) { return k === 'delta' ? deltaPct(l) : l[k]; }
function sorted(list, st) {
  var k = st.k, dir = st.dir;
  return list.slice().sort(function (a, b) {
    var la = isLiked(a), lb = isLiked(b);
    if (la !== lb) return la ? -1 : 1; // liked cars stay on top whatever the sort
    var x = sortVal(a, k), y = sortVal(b, k);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === 'string') return dir * x.localeCompare(y, 'uk');
    return dir * (x - y);
  });
}

function historySvg(h) {
  if (h.length < 2 || h.some(function (x) { return x.currency !== h[0].currency; })) return '';
  var W = 260, H = 90, p = 8;
  var t0 = Date.parse(h[0].at), t1 = Date.parse(h[h.length - 1].at) || t0 + 1;
  var ps = h.map(function (x) { return x.price; });
  var lo = Math.min.apply(null, ps), hi = Math.max.apply(null, ps);
  if (hi === lo) { hi += 1; lo -= 1; }
  var X = function (t) { return p + (t1 === t0 ? 0 : (t - t0) / (t1 - t0)) * (W - 2 * p); };
  var Y = function (v) { return H - p - (v - lo) / (hi - lo) * (H - 2 * p); };
  var d = '', dots = '';
  h.forEach(function (x, i) {
    var px = X(Date.parse(x.at)), py = Y(x.price);
    d += (i ? ' H' + px.toFixed(1) + ' V' : 'M' + px.toFixed(1) + ' ') + py.toFixed(1) + (i ? '' : '');
    dots += '<circle class="dot" cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="2.5"><title>' + fmtD(x.at) + ': ' + money(x.price, x.currency) + '</title></circle>';
  });
  return '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Історія цін"><path class="ln" d="' + d + '"/>' + dots + '</svg>';
}
function historyHtml(l) {
  var h = l.priceHistory;
  if (!h.length) return '<em class="flat">Немає історії цін</em>';
  var items = h.map(function (x, i) {
    var ch = i && x.currency === h[i - 1].currency ? x.price - h[i - 1].price : 0;
    var c = ch ? ' <span class="' + (ch < 0 ? 'down' : 'up') + '">(' + (ch < 0 ? '−' : '+') + money(Math.abs(ch), x.currency) + ')</span>' : '';
    return '<li>' + fmtD(x.at) + ' — <b>' + money(x.price, x.currency) + '</b>' + (x.currency !== 'USD' && x.priceUsd != null ? ' <span class="flat">≈$' + fmtNum(x.priceUsd) + '</span>' : '') + c + '</li>';
  }).join('');
  return '<div class="hist-in"><ul>' + items + '</ul>' + historySvg(h) + '</div>';
}

function priceCell(l) {
  if (l.priceUsd == null) return '—';
  var s = '$' + fmtNum(l.priceUsd);
  return l.currency && l.currency !== 'USD' && l.price != null ? s + '<br><span class="flat">' + money(l.price, l.currency) + '</span>' : s;
}
// Rows for the active and sold tables; sold ones get an extra "left the market" date column.
function renderRows(tbody, table, list, st, withClosed) {
  var cols = withClosed ? 9 : 8, html = '';
  list.forEach(function (l) {
    var m = markOf(l);
    html += '<tr class="row' + (m.mark === 'like' ? ' liked' : m.mark === 'strike' ? ' struck' : '') + '" data-id="' + l.id + '">' + markCell(m) +
      '<td class="title"><a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.title) + '</a>' +
      (m.note ? '<div class="mnote">' + esc(m.note) + '</div>' : '') + '</td>' +
      '<td class="n">' + (l.year || '—') + '</td><td class="n">' + (l.mileageKm == null ? '—' : fmtNum(l.mileageKm / 1000)) + '</td>' +
      '<td>' + esc(l.city || '—') + '</td><td class="n">' + priceCell(l) + '</td>' +
      '<td class="n">' + deltaHtml(l) + '</td><td class="n">' + l.daysOnMarket + '</td>' +
      (withClosed ? '<td class="n">' + fmtD(l.closedAt) + '</td>' : '') + '</tr>';
    if (expanded[l.id]) html += '<tr class="hist"><td colspan="' + cols + '">' + historyHtml(l) + '</td></tr>';
  });
  if (!list.length) html = '<tr><td colspan="' + cols + '" class="flat" style="text-align:center;padding:24px">Нічого не знайдено</td></tr>';
  $(tbody).innerHTML = html;
  Array.prototype.forEach.call(document.querySelectorAll('#' + table + ' th'), function (th) {
    th.className = th.className.replace(/\s*(asc|desc)/g, '');
    if (th.dataset.k === st.k) th.className += ' ' + (st.dir > 0 ? 'asc' : 'desc');
  });
}

function renderActive() {
  var list = sorted(filtered(), sorts.active);
  $('count').textContent = 'Показано ' + list.length + ' з ' + data.active.filter(inSearch).length;
  renderRows('rows', 'tbl', list, sorts.active, false);
}

function refreshModelOptions() {
  var brand = $('f-brand').value;
  var models = uniq(data.active.filter(function (l) { return inSearch(l) && (!brand || l.brand === brand); }).map(function (l) { return l.model; }));
  setOptions($('f-model'), models.map(function (m) { return { v: m, t: m }; }), 'Усі моделі', true);
}
function refreshBrandOptions() {
  var brands = uniq(data.active.filter(inSearch).map(function (l) { return l.brand; }));
  setOptions($('f-brand'), brands.map(function (m) { return { v: m, t: m }; }), 'Усі марки', true);
}

var BUCKETS = [['$0–5k', 0, 5000], ['$5–10k', 5000, 10000], ['$10–15k', 10000, 15000], ['$15–20k', 15000, 20000], ['$20–30k', 20000, 30000], ['$30k+', 30000, Infinity]];

function barChart(rows) {
  var W = 640, rowH = 24, left = 150, right = 110, H = rows.length * rowH + 24;
  var max = Math.max.apply(null, rows.map(function (r) { return r.v; }).concat([1]));
  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Медіана днів до продажу">';
  rows.forEach(function (r, i) {
    var y = 8 + i * rowH, w = Math.max(1, r.v / max * (W - left - right));
    s += '<text x="' + (left - 8) + '" y="' + (y + 14) + '" text-anchor="end">' + esc(r.label.length > 22 ? r.label.slice(0, 21) + '…' : r.label) + '</text>' +
      '<rect class="bar" x="' + left + '" y="' + y + '" width="' + w.toFixed(1) + '" height="16" rx="3"><title>' + esc(r.label) + ': ' + fmtNum(r.v) + ' дн., продано ' + r.n + '</title></rect>' +
      '<text class="m" x="' + (left + w + 6).toFixed(1) + '" y="' + (y + 13) + '">' + fmtNum(r.v) + ' дн. (' + r.n + ')</text>';
  });
  return s + '<line class="ax" x1="' + left + '" y1="4" x2="' + left + '" y2="' + (H - 4) + '"/></svg>';
}

function soldFiltered() {
  var period = Number($('s-period').value) || 0;
  var since = period ? Date.parse(data.generatedAt) - period * 86400000 : 0;
  var q = $('s-text').value.trim().toLowerCase();
  return data.sold.filter(function (l) {
    if (!inSearch(l)) return false;
    if (since && Date.parse(l.closedAt) < since) return false;
    if (!markFilter(l, $('s-mark').value)) return false;
    if (q && haystack(l).indexOf(q) < 0) return false;
    return true;
  });
}
function renderSoldList() {
  var list = sorted(soldFiltered(), sorts.sold);
  $('s-count').textContent = 'Показано ' + list.length + ' з ' + data.sold.filter(inSearch).length;
  renderRows('s-rows', 't-sold', list, sorts.sold, true);
}
function discounts(list) {
  return list.map(deltaPct).filter(function (p) { return p != null && p < 0; }).map(function (p) { return -p; });
}
function pct(v) { return v == null ? '—' : '−' + v.toFixed(1).replace('.', ',') + '%'; }
function usdMedian(list) { return median(list.filter(function (x) { return x.priceUsd != null; }).map(function (x) { return x.priceUsd; })); }
function kyivMonth(iso) {
  try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' }); } catch (e) { return iso.slice(0, 7); }
}

function renderSold() {
  var sold = soldFiltered();
  $('sold-empty').hidden = sold.length > 0;
  $('sold-body').hidden = sold.length === 0;
  if (!sold.length) return;
  renderSoldList();
  var disc = discounts(sold);
  var tiles = [
    [String(sold.length), 'продано / знято'],
    [usdMedian(sold) == null ? '—' : '$' + fmtNum(usdMedian(sold)), 'медіана останньої ціни'],
    [fmtNum(median(sold.map(function (x) { return x.daysOnMarket; }))) + ' дн.', 'медіана днів на ринку'],
    [disc.length + ' з ' + sold.length, 'знижували ціну'],
    [pct(median(disc)), 'медіана знижки (серед тих, хто знижував)'],
  ];
  $('s-tiles').innerHTML = tiles.map(function (t) { return '<div class="tile"><b>' + esc(t[0]) + '</b><span>' + esc(t[1]) + '</span></div>'; }).join('');
  var months = {};
  sold.forEach(function (s) { var m = kyivMonth(s.closedAt); (months[m] = months[m] || []).push(s); });
  $('t-months').tBodies[0].innerHTML = Object.keys(months).sort().reverse().map(function (m) {
    var g = months[m], d = discounts(g), p = usdMedian(g);
    var label = new Date(m + '-15T12:00:00Z').toLocaleDateString('uk-UA', { month: 'long', year: 'numeric' });
    return '<tr><td>' + esc(label) + '</td><td class="n">' + g.length + '</td><td class="n">' + (p == null ? '—' : '$' + fmtNum(p)) + '</td><td class="n">' +
      fmtNum(median(g.map(function (x) { return x.daysOnMarket; }))) + '</td><td class="n">' + d.length + '</td><td class="n">' + pct(median(d)) + '</td></tr>';
  }).join('');
  var groups = {};
  sold.forEach(function (s) {
    var k = ((s.brand || '') + ' ' + (s.model || '')).trim() || 'Невідомо';
    (groups[k] = groups[k] || []).push(s);
  });
  var models = Object.keys(groups).map(function (k) {
    var g = groups[k], d = g.map(function (x) { return x.daysOnMarket; });
    return { k: k, n: g.length, med: median(d), avg: avg(d), price: median(g.filter(function (x) { return x.priceUsd != null; }).map(function (x) { return x.priceUsd; })) };
  }).sort(function (a, b) { return b.n - a.n || a.k.localeCompare(b.k, 'uk'); });
  $('t-models').tBodies[0].innerHTML = models.map(function (m) {
    return '<tr><td>' + esc(m.k) + '</td><td class="n">' + m.n + '</td><td class="n">' + fmtNum(m.med) + '</td><td class="n">' + fmtNum(m.avg) + '</td><td class="n">' + (m.price == null ? '—' : '$' + fmtNum(m.price)) + '</td></tr>';
  }).join('');
  $('t-buckets').tBodies[0].innerHTML = BUCKETS.map(function (b) {
    var g = sold.filter(function (s) { return s.priceUsd != null && s.priceUsd >= b[1] && s.priceUsd < b[2]; });
    return '<tr><td>' + b[0] + '</td><td class="n">' + g.length + '</td><td class="n">' + (g.length ? fmtNum(median(g.map(function (x) { return x.daysOnMarket; }))) : '—') + '</td></tr>';
  }).join('');
  $('chart').innerHTML = barChart(models.slice(0, 15).map(function (m) { return { label: m.k, v: m.med, n: m.n }; }));
}

// ---- Marks: likes, strikes and notes, committed to marks.json through the GitHub API ----
function markOf(l, from) {
  var src = from || marks, best = null;
  (l.adIds || [l.id]).forEach(function (id) {
    var m = src[id];
    if (m && (!best || (m.at || '') > (best.at || ''))) best = m;
  });
  return best || {};
}
function isLiked(l) { return markOf(l).mark === 'like'; }
function markFilter(l, f) {
  if (!f) return true;
  var m = markOf(l);
  if (f === 'like' || f === 'strike') return m.mark === f;
  if (f === 'nostrike') return m.mark !== 'strike';
  if (f === 'note') return !!m.note;
  return true;
}
function haystack(l) {
  return (l.title + ' ' + (l.city || '') + ' ' + (l.brand || '') + ' ' + (l.model || '') + ' ' + (markOf(l).note || '')).toLowerCase();
}
function canEdit() { return !!data.repo; }
function markCell(m) {
  if (!canEdit()) return '<td class="mk">' + (m.mark === 'like' ? '👍' : m.mark === 'strike' ? '✖' : '') + '</td>';
  return '<td class="mk">' +
    '<button class="mb' + (m.mark === 'like' ? ' on' : '') + '" data-act="like" title="Подобається" aria-label="Подобається" aria-pressed="' + (m.mark === 'like') + '">👍</button>' +
    '<button class="mb' + (m.mark === 'strike' ? ' on' : '') + '" data-act="strike" title="Не підходить" aria-label="Не підходить" aria-pressed="' + (m.mark === 'strike') + '">✖</button>' +
    '<button class="mb' + (m.note ? ' on' : '') + '" data-act="note" title="Примітка" aria-label="Примітка">📝</button></td>';
}

function token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
function setToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* private mode */ } renderTokenBtn(); }
function askToken() {
  var t = prompt(
    'Щоб зберігати позначки, потрібен GitHub-токен (один раз на пристрій).\n\n' +
    'github.com → Settings → Developer settings → Fine-grained tokens → Generate:\n' +
    '• Repository access: Only select repositories → ' + data.repo + '\n' +
    '• Permissions → Contents: Read and write\n\n' +
    'Токен зберігається лише в цьому браузері. Порожнє поле — видалити токен.', token());
  if (t === null) return false;
  setToken(t.trim());
  if (token()) loadMarks();
  return !!token();
}
function renderTokenBtn() {
  var b = $('token');
  if (!canEdit()) { b.hidden = true; return; }
  b.hidden = false;
  b.textContent = token() ? '🔑 Позначки: редагування' : '🔑 Позначки: лише перегляд';
}
function syncMsg(text, bad) { var el = $('msync'); el.textContent = text || ''; el.className = 'msync' + (bad ? ' bad' : ''); }

function api(method, body) {
  var h = { Accept: 'application/vnd.github+json' };
  if (token()) h.Authorization = 'Bearer ' + token();
  if (body) h['Content-Type'] = 'application/json';
  return fetch('https://api.github.com/repos/' + data.repo + '/contents/marks.json', {
    method: method, headers: h, cache: 'no-store', body: body ? JSON.stringify(body) : undefined,
  });
}
function b64decode(s) {
  var bin = atob(s.replace(/\s/g, '')), bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function b64encode(s) {
  var bytes = new TextEncoder().encode(s), bin = '';
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
/** Latest marks.json from GitHub: { marks, sha } (sha null when the file does not exist yet). */
function fetchMarks() {
  return api('GET').then(function (r) {
    if (r.status === 404) return { marks: {}, sha: null };
    if (r.status === 401) { setToken(''); throw new Error('токен недійсний або прострочений'); }
    if (!r.ok) throw new Error('GitHub HTTP ' + r.status);
    return r.json().then(function (j) { return { marks: JSON.parse(b64decode(j.content)) || {}, sha: j.sha }; });
  });
}
function rerender() { renderActive(); renderSold(); }
function loadMarks() {
  if (!canEdit()) return;
  fetchMarks().then(function (f) { marks = f.marks; rerender(); })
    .catch(function (e) { syncMsg('Позначки з файлу на момент збірки (' + e.message + ')', true); });
}
function serialize(m) {
  var out = {};
  Object.keys(m).sort(function (a, b) { return a - b; }).forEach(function (k) { out[k] = m[k]; });
  return JSON.stringify(out, null, 2) + '\n';
}
/**
 * The vehicle's new mark goes on this ad and earlier ads of the vehicle lose theirs, so clearing a
 * mark on a repost does not bring back the old one.
 */
function applyChange(all, l, change) {
  var next = {}, cur = {};
  Object.keys(all).forEach(function (k) { next[k] = all[k]; });
  var prev = markOf(l, all);
  cur.mark = 'mark' in change ? change.mark : prev.mark;
  cur.note = 'note' in change ? change.note : prev.note;
  (l.adIds || [l.id]).forEach(function (id) { delete next[id]; });
  var e = {};
  if (cur.mark) e.mark = cur.mark;
  if (cur.note) e.note = cur.note;
  if (e.mark || e.note) { e.at = new Date().toISOString(); next[l.id] = e; }
  return next;
}
function describe(l, change) {
  var what = 'note' in change ? 'note' : change.mark || 'unmark';
  return 'marks: ' + what + ' #' + l.id + ' ' + (l.title || '').slice(0, 60);
}
var saving = Promise.resolve();
function saveMark(l, change) {
  if (!token() && !askToken()) return;
  var before = marks;
  marks = applyChange(marks, l, change); // optimistic
  rerender();
  syncMsg('Збереження…');
  saving = saving.then(function () { return commit(l, change, 0); }).then(function () {
    syncMsg('Збережено');
  }, function (e) {
    marks = before; rerender();
    syncMsg('Не збережено: ' + e.message, true);
    loadMarks(); // back to what GitHub really has
  });
}
function commit(l, change, attempt) {
  // Always start from the live file: the phone and the laptop may both have changed it.
  return fetchMarks().then(function (f) {
    var next = applyChange(f.marks, l, change);
    var body = { message: describe(l, change), content: b64encode(serialize(next)) };
    if (f.sha) body.sha = f.sha;
    return api('PUT', body).then(function (r) {
      if ((r.status === 409 || r.status === 422) && attempt < 2) return commit(l, change, attempt + 1); // someone committed in between
      if (r.status === 401) { setToken(''); throw new Error('токен недійсний або прострочений'); }
      if (r.status === 403 || r.status === 404) throw new Error('токен не має доступу Contents: write до ' + data.repo);
      if (!r.ok) throw new Error('GitHub HTTP ' + r.status);
      marks = next; rerender();
    });
  });
}
function onMarkClick(btn, list) {
  var id = Number(btn.closest('tr').dataset.id);
  var l = list.filter(function (x) { return x.id === id; })[0];
  if (!l) return;
  var m = markOf(l), act = btn.dataset.act;
  if (act === 'note') {
    var t = prompt('Примітка до «' + l.title + '» (порожньо — видалити):', m.note || '');
    if (t === null) return;
    t = t.trim().slice(0, 500);
    if (t === (m.note || '')) return;
    saveMark(l, { note: t || undefined });
  } else {
    saveMark(l, { mark: m.mark === act ? undefined : act });
  }
}

function renderHeader() {
  $('updated').textContent = 'Оновлено: ' + fmtDT(data.generatedAt) + ' (Київ)';
  var b = $('runstatus'), r = data.lastRun;
  if (!r) { b.textContent = 'Запусків ще не було'; b.className = 'badge'; return; }
  b.className = 'badge ' + (r.ok ? 'ok' : 'fail');
  b.textContent = 'Останній запуск: ' + fmtDT(r.finishedAt || r.startedAt) + ' — ' + (r.ok ? 'успішно' : 'з помилками') + (r.requests != null ? ', запитів: ' + r.requests : '');
}

function hashSearch() {
  var m = /(?:^#|&)s=([^&]*)/.exec(location.hash);
  if (!m) return null;
  var name = decodeURIComponent(m[1]);
  var s = data.searches.filter(function (x) { return x.name === name; })[0];
  return s ? s.id : null;
}
function selectSearch(id) {
  curSid = id;
  Array.prototype.forEach.call(document.querySelectorAll('.stab'), function (b) { b.classList.toggle('active', Number(b.dataset.id) === id); });
  refreshBrandOptions(); refreshModelOptions();
  renderActive(); renderSold();
}
function renderSearchTabs() {
  var nav = $('stabs');
  nav.innerHTML = data.searches.map(function (s) { return '<button class="stab" data-id="' + s.id + '">' + esc(s.name) + '</button>'; }).join('');
  nav.classList.toggle('single', data.searches.length < 2);
  nav.onclick = function (e) {
    var b = e.target.closest('.stab'); if (!b) return;
    var s = data.searches.filter(function (x) { return x.id === Number(b.dataset.id); })[0];
    history.replaceState(null, '', '#s=' + encodeURIComponent(s.name));
    selectSearch(s.id);
  };
}

function init() {
  marks = data.marks || {};
  renderHeader();
  renderTokenBtn();
  $('token').onclick = askToken;
  renderSearchTabs();
  selectSearch(hashSearch() || (data.searches[0] ? data.searches[0].id : null));
  window.onhashchange = function () { var id = hashSearch(); if (id) selectSearch(id); };
  $('f-brand').onchange = function () { refreshModelOptions(); renderActive(); };
  ['f-model', 'f-yfrom', 'f-yto', 'f-pfrom', 'f-pto'].forEach(function (id) { $(id).oninput = renderActive; });
  $('f-text').oninput = renderActive;
  $('f-mark').onchange = renderActive;
  $('s-mark').onchange = renderSold;
  $('s-period').onchange = renderSold;
  $('s-text').oninput = renderSold;
  function sortable(table, st, render) {
    $(table).tHead.onclick = function (e) {
      var th = e.target.closest('th'); if (!th) return;
      var k = th.dataset.k;
      if (!k) return;
      if (st.k === k) st.dir = -st.dir; else { st.k = k; st.dir = (k === 'title' || k === 'city') ? 1 : -1; }
      render();
    };
  }
  function expandable(tbody, render, list) {
    $(tbody).onclick = function (e) {
      var btn = e.target.closest('button.mb');
      if (btn) { onMarkClick(btn, list()); return; }
      if (e.target.closest('a, td.mk')) return;
      var tr = e.target.closest('tr.row'); if (!tr) return;
      var id = tr.dataset.id;
      if (expanded[id]) delete expanded[id]; else expanded[id] = true;
      render();
    };
  }
  sortable('tbl', sorts.active, renderActive);
  sortable('t-sold', sorts.sold, renderSoldList);
  expandable('rows', renderActive, function () { return data.active; });
  expandable('s-rows', renderSoldList, function () { return data.sold; });
  loadMarks();
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
    t.onclick = function () {
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (x) { x.classList.toggle('active', x === t); });
      $('tab-active').hidden = t.dataset.tab !== 'active';
      $('tab-sold').hidden = t.dataset.tab !== 'sold';
    };
  });
}

fetch('./data.json', { cache: 'no-cache' }).then(function (r) {
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}).then(function (d) { data = d; init(); }).catch(function (e) {
  var el = $('error'); el.hidden = false; el.textContent = 'Не вдалося завантажити data.json: ' + e.message;
  $('tab-active').hidden = true;
});
})();
