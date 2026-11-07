'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const FLOW = { thisMonth: 0, lastMonth: 1, thisYear: 2, lastYear: 3, lifetime: 4 };
const DAYS_PER_MONTH = 30, MONTHS_PER_YEAR = 12, YEARS_PER_QUARTER_CENTURY = 25;
const ROW_NAMES = { import: 'Import', fuel: 'Treibstoff', export: 'Export', construction: 'Bau', unknown: 'Entfernte Mods' };
const COLORS = { produced: '#6fcf7f', consumed: '#ee7a7a', quantity: '#7db4ff', stored: '#ecc45c' };

const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
function fmt(v) {
	if (v === null || v === undefined) return '–';
	const a = Math.abs(v);
	if (a >= 1e6) return nf.format(v / 1e6) + ' Mio';
	if (a >= 1e4) return nf.format(v / 1e3) + ' k';
	return nf.format(v);
}

function el(tag, className, text) {
	const e = document.createElement(tag);
	if (className) e.className = className;
	if (text !== undefined) e.textContent = text;
	return e;
}

async function getJson(url) {
	const r = await fetch(url);
	if (!r.ok) throw new Error(url + ' -> ' + r.status);
	return r.json();
}

// ------------------------------------------------------------------------------------------------ state / SSE

let state = null;
let sessionId = '';
let names = new Map();         // product id -> name, from the catalog
const cards = new Map();

function iconUrl(id) {
	return '/api/icons/' + encodeURIComponent(id) + '?v=' + sessionId;
}

function connect() {
	const source = new EventSource('/api/events');
	source.addEventListener('state', (event) => {
		state = JSON.parse(event.data);
		render();
	});
	source.onerror = () => setConnection(false, 'Verbindung zum Server verloren');
}

function setConnection(online, text) {
	const conn = $('#conn');
	conn.classList.toggle('off', !online);
	$('span', conn).textContent = text;
}

function render() {
	const info = state.info;
	if (info && info.sessionId !== sessionId) {
		sessionId = info.sessionId;
		cards.clear();
		$('#cards').replaceChildren();
		loadCatalog();
	}
	setConnection(state.online, state.online ? 'live' : state.error);
	if (info) {
		$('#date').textContent = 'Jahr ' + info.date.split('-')[0] + ' · Monat ' + info.date.split('-')[1] + ' · Tag ' + info.date.split('-')[2];
		const speed = $('#speed');
		speed.textContent = info.isPaused ? 'Pausiert' : info.speed + '×';
		speed.classList.toggle('paused', info.isPaused);
	}
	renderCards();
	renderOverview();
	if (openId) updateDetailValues();
}

function flow(stats, series, period) {
	const f = stats && stats[series];
	return f ? f[FLOW[period]] : null;
}

function renderCards() {
	const container = $('#cards');
	$('#pinnedEmpty').hidden = state.pinned.length > 0;
	const wanted = state.pinned.map((p) => p.id);
	for (const id of [...cards.keys()]) {
		if (!wanted.includes(id)) {
			cards.get(id).root.remove();
			cards.delete(id);
		}
	}
	state.pinned.forEach((product, index) => {
		let card = cards.get(product.id);
		if (!card) {
			card = makeCard(product);
			cards.set(product.id, card);
		}
		if (container.children[index] !== card.root) {
			container.insertBefore(card.root, container.children[index] || null);
		}
		const s = state.stats[product.id];
		card.qty.textContent = fmt(s && s.quantity);
		const capacity = s ? s.storageCapacity : 0;
		card.bar.hidden = !(capacity > 0);
		card.fill.style.width = capacity > 0 ? Math.min(100, (s.stored / capacity) * 100) + '%' : '0';
		card.bar.title = 'Lager: ' + fmt(s && s.stored) + ' / ' + fmt(capacity);
		const produced = flow(s, 'produced', 'thisMonth'), consumed = flow(s, 'consumed', 'thisMonth');
		card.produced.textContent = '▲ ' + fmt(produced);
		card.consumed.textContent = '▼ ' + fmt(consumed);
		const net = (produced || 0) - (consumed || 0);
		card.net.textContent = (net > 0 ? '+' : '') + fmt(net) + ' Monat';
		card.net.className = net > 0 ? 'up' : net < 0 ? 'down' : '';
	});
}

function makeCard(product) {
	const root = el('div', 'card');
	const top = el('div', 'top');
	const img = el('img');
	img.alt = '';
	img.src = iconUrl(product.id);
	img.onerror = () => img.remove();
	top.append(img, el('span', 'name', product.name));
	const qty = el('div', 'qty');
	const bar = el('div', 'bar');
	const fill = el('div');
	bar.append(fill);
	const row = el('div', 'flow');
	const produced = el('span', 'up'), consumed = el('span', 'down'), net = el('span');
	row.append(produced, consumed, net);
	root.append(top, qty, bar, row);
	root.onclick = () => openDetail(product.id, product.name);
	return { root, qty, bar, fill, produced, consumed, net };
}

// ------------------------------------------------------------------------------------------------ tabs

let activeTab = 'overview';
$('#tabs').onclick = (event) => {
	const tab = event.target.dataset && event.target.dataset.tab;
	if (!tab) return;
	activeTab = tab;
	for (const b of $('#tabs').children) b.classList.toggle('active', b.dataset.tab === tab);
	for (const name of ['overview', 'pinned', 'all', 'live']) $('#tab-' + name).hidden = name !== tab;
	if (tab === 'all' || tab === 'overview') { renderTable(); renderOverview(); refreshAll(); }
	if (tab === 'live') refreshShot();
};

// ------------------------------------------------------------------------------------------------ all products

let catalog = [];
let allStats = {};
let sortKey = 'name', sortDir = 1;

async function loadCatalog() {
	try {
		catalog = (await getJson('/api/products')).products;
		names = new Map(catalog.map((p) => [p.id, p.name]));
		refreshAll();
	} catch (e) { /* retried on next session change */ }
}

async function refreshAll() {
	if (activeTab !== 'all' && activeTab !== 'overview') return;
	try {
		allStats = (await getJson('/api/stats')).products;
		renderTable();
		renderOverview();
	} catch (e) { /* keep old data */ }
}
setInterval(refreshAll, 5000);

function rowValues(p) {
	const s = allStats[p.id] || {};
	const lastNet = (flow(s, 'produced', 'lastMonth') || 0) - (flow(s, 'consumed', 'lastMonth') || 0);
	return {
		name: p.name, quantity: s.quantity || 0, stored: s.stored || 0,
		produced: flow(s, 'produced', 'thisMonth') || 0, consumed: flow(s, 'consumed', 'thisMonth') || 0, lastNet,
	};
}

function renderTable() {
	const text = $('#filter').value.trim().toLowerCase();
	const rows = catalog.filter((p) => !text || p.name.toLowerCase().includes(text)).map((p) => ({ p, v: rowValues(p) }));
	rows.sort((a, b) => {
		const x = a.v[sortKey], y = b.v[sortKey];
		return (typeof x === 'string' ? x.localeCompare(y, 'de') : x - y) * sortDir;
	});
	const body = $('#table tbody');
	body.replaceChildren(...rows.map(({ p, v }) => {
		const tr = el('tr');
		const name = el('td');
		const img = el('img');
		img.alt = '';
		img.loading = 'lazy';
		img.src = iconUrl(p.id);
		img.onerror = () => img.remove();
		name.append(img, p.name);
		tr.append(name);
		for (const key of ['quantity', 'stored', 'produced', 'consumed', 'lastNet']) {
			const td = el('td', 'num', fmt(v[key]));
			if (key === 'lastNet') td.className = 'num ' + (v[key] > 0 ? 'up' : v[key] < 0 ? 'down' : '');
			tr.append(td);
		}
		tr.onclick = () => openDetail(p.id, p.name);
		return tr;
	}));
}
$('#filter').oninput = renderTable;
$('#table thead').onclick = (event) => {
	const key = event.target.dataset && event.target.dataset.sort;
	if (!key) return;
	sortDir = key === sortKey ? -sortDir : key === 'name' ? 1 : -1;
	sortKey = key;
	renderTable();
};

// ------------------------------------------------------------------------------------------------ overview

let ovPeriod = 'thisMonth';
const OVERVIEW_ROWS = 8;

$('#ovSwitch').onclick = (event) => {
	if (!event.target.dataset.ov) return;
	ovPeriod = event.target.dataset.ov;
	setActive($('#ovSwitch'), 'ov', ovPeriod);
	renderOverview();
};

function kpi(label, value, warn) {
	const d = el('div', warn ? 'kpi warn' : 'kpi');
	d.append(el('b', '', value), el('span', '', label));
	return d;
}

// items: { id, name, value, text, sub, cls }; the bar is relative to the largest value.
function fillRanking(container, items, barClass, emptyText = 'Nichts auffällig.') {
	container.replaceChildren();
	if (items.length === 0) {
		container.append(el('p', 'note', emptyText));
		return;
	}
	const max = Math.max(...items.map((i) => i.value));
	for (const item of items.slice(0, OVERVIEW_ROWS)) {
		const row = el('div', 'row');
		row.append(el('span', '', item.name), el('b', '', item.text));
		if (item.sub) row.append(el('span', 'sub', item.sub));
		const bar = el('div', 'bar');
		const fill = el('div', barClass);
		fill.style.width = (max > 0 ? (item.value / max) * 100 : 0) + '%';
		bar.append(fill);
		row.append(bar);
		row.onclick = () => openDetail(item.id, item.name);
		container.append(row);
	}
}

function renderOverview() {
	if (!state || activeTab !== 'overview') return;
	const info = state.info;
	const rows = catalog.map((p) => {
		const s = allStats[p.id] || {};
		return {
			id: p.id, name: p.name, quantity: s.quantity || 0, stored: s.stored || 0, capacity: s.storageCapacity || 0,
			produced: flow(s, 'produced', ovPeriod) || 0, consumed: flow(s, 'consumed', ovPeriod) || 0,
		};
	});
	const active = rows.filter((r) => r.produced > 0 || r.consumed > 0);
	const deficits = rows.filter((r) => r.consumed > r.produced).sort((a, b) => (b.consumed - b.produced) - (a.consumed - a.produced));
	const nearlyFull = rows.filter((r) => r.capacity > 0 && r.stored / r.capacity >= 0.8)
		.sort((a, b) => b.stored / b.capacity - a.stored / a.capacity);

	const kpis = $('#kpis');
	kpis.replaceChildren();
	if (info) {
		const [year, month, day] = info.date.split('-');
		kpis.append(kpi('Spielzeit', 'J' + year + ' M' + month + ' T' + day));
		kpis.append(kpi('Geschwindigkeit', info.isPaused ? 'Pausiert' : info.speed + '×', info.isPaused));
	}
	kpis.append(kpi('Freigeschaltete Produkte', String(catalog.length)));
	kpis.append(kpi('Produkte in Bewegung', String(active.length)));
	kpis.append(kpi('Produkte im Defizit', String(deficits.length), deficits.length > 0));
	kpis.append(kpi('Lager fast voll', String(nearlyFull.length), nearlyFull.length > 0));

	const byValue = (key) => rows.filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key])
		.map((r) => ({ id: r.id, name: r.name, value: r[key], text: fmt(r[key]) }));
	fillRanking($('#ovProduced'), byValue('produced'), 'goodbar', 'Noch keine Produktion.');
	fillRanking($('#ovConsumed'), byValue('consumed'), 'badbar', 'Noch kein Verbrauch.');
	fillRanking($('#ovDeficit'), deficits.map((r) => ({
		id: r.id, name: r.name, value: r.consumed - r.produced, text: '−' + fmt(r.consumed - r.produced),
		sub: 'Bestand ' + fmt(r.quantity),
	})), 'badbar');
	fillRanking($('#ovFull'), nearlyFull.map((r) => ({
		id: r.id, name: r.name, value: r.stored / r.capacity, text: Math.round((r.stored / r.capacity) * 100) + ' %',
		sub: fmt(r.stored) + ' / ' + fmt(r.capacity),
	})), 'warnbar');
}

// ------------------------------------------------------------------------------------------------ live image

let shotEnabled = false;
function refreshShot() {
	if (!shotEnabled || activeTab !== 'live') return;
	const img = new Image();
	img.onload = () => { $('#shot').src = img.src; };
	img.src = '/api/screenshot?t=' + Date.now();
}
setInterval(refreshShot, 8000);

// ------------------------------------------------------------------------------------------------ detail dialog

let openId = null, resolution = 'month', period = 'lastMonth', detailTimer = null;

function openDetail(id, name) {
	openId = id;
	$('#dName').textContent = name;
	$('#dIcon').src = iconUrl(id);
	$('#dIcon').onerror = () => { $('#dIcon').removeAttribute('src'); };
	$('#detail').showModal();
	updateDetailValues();
	loadDetail();
	detailTimer = setInterval(loadDetail, 10000);
}

function closeDetail() {
	openId = null;
	clearInterval(detailTimer);
	$('#detail').close();
}
$('#dClose').onclick = closeDetail;
$('#detail').addEventListener('close', () => { openId = null; clearInterval(detailTimer); });
$('#detail').addEventListener('click', (event) => { if (event.target === $('#detail')) closeDetail(); });

function setActive(container, attr, value) {
	for (const b of container.children) b.classList.toggle('active', b.dataset[attr] === value);
}
$('#resSwitch').onclick = (event) => {
	if (!event.target.dataset.res) return;
	resolution = event.target.dataset.res;
	setActive($('#resSwitch'), 'res', resolution);
	loadHistory();
};
$('#periodSwitch').onclick = (event) => {
	if (!event.target.dataset.p) return;
	period = event.target.dataset.p;
	setActive($('#periodSwitch'), 'p', period);
	loadSources();
};

function updateDetailValues() {
	const s = (state.stats && state.stats[openId]) || allStats[openId];
	const box = $('#dValues');
	box.replaceChildren();
	if (!s) return;
	const items = [
		['Menge', fmt(s.quantity)], ['Gelagert', fmt(s.stored) + ' / ' + fmt(s.storageCapacity)],
		['Produziert (Monat)', fmt(flow(s, 'produced', 'thisMonth'))], ['Verbraucht (Monat)', fmt(flow(s, 'consumed', 'thisMonth'))],
		['Produziert (gesamt)', fmt(flow(s, 'produced', 'lifetime'))], ['Verbraucht (gesamt)', fmt(flow(s, 'consumed', 'lifetime'))],
	];
	for (const [label, value] of items) {
		const d = el('div');
		d.append(el('b', '', value), el('span', '', label));
		box.append(d);
	}
}

async function loadDetail() {
	if (!openId) return;
	if (!state.stats[openId] && !allStats[openId]) {
		try { allStats = { ...allStats, ...(await getJson('/api/stats?ids=' + openId)).products }; updateDetailValues(); } catch (e) { /* ignore */ }
	}
	loadHistory();
	loadSources();
}

// Game dates: 30 days per month, 12 months per year.
function addPeriods(start, res, n) {
	const [y, m, d] = start.split('-').map(Number);
	if (res === 'day') {
		const days = (y * MONTHS_PER_YEAR + m - 1) * DAYS_PER_MONTH + d - 1 + n;
		const months = Math.floor(days / DAYS_PER_MONTH);
		return Math.floor(months / MONTHS_PER_YEAR) + '-' + (months % MONTHS_PER_YEAR + 1) + '-' + (days % DAYS_PER_MONTH + 1);
	}
	if (res === 'month') {
		const months = y * MONTHS_PER_YEAR + m - 1 + n;
		return 'J' + Math.floor(months / MONTHS_PER_YEAR) + ' M' + (months % MONTHS_PER_YEAR + 1);
	}
	const years = y + (res === 'quarterCentury' ? n * YEARS_PER_QUARTER_CENTURY : n);
	return res === 'quarterCentury' ? 'J' + years + '–' + (years + YEARS_PER_QUARTER_CENTURY - 1) : 'J' + years;
}

async function loadHistory() {
	const id = openId, res = resolution;
	try {
		const h = await getJson('/api/history?ids=' + id + '&resolution=' + res);
		if (id !== openId || res !== resolution) return;
		const p = h.products[id] || {};
		const len = Math.max(0, ...Object.values(p).map((a) => a.length));
		const labels = Array.from({ length: len }, (_, i) => addPeriods(h.start, res, i));
		const hasFlow = Boolean(p.produced);
		$('#flowChart').hidden = !hasFlow;
		$('#flowTitle').hidden = !hasFlow;
		if (hasFlow) drawChart($('#flowChart'), labels, [
			{ name: 'Produziert', color: COLORS.produced, values: p.produced },
			{ name: 'Verbraucht', color: COLORS.consumed, values: p.consumed },
		]);
		drawChart($('#levelChart'), labels, [
			{ name: 'Menge', color: COLORS.quantity, values: p.quantity || [] },
			...(p.stored ? [{ name: 'Gelagert', color: COLORS.stored, values: p.stored }] : []),
		]);
	} catch (e) { /* keep old charts */ }
}

async function loadSources() {
	const id = openId, per = period;
	try {
		const s = await getJson('/api/sources?ids=' + id + '&period=' + per);
		if (id !== openId || per !== period) return;
		const data = s.products[id] || {};
		fillSources($('#srcProduced'), data.produced, s.names || {});
		fillSources($('#srcConsumed'), data.consumed, s.names || {});
	} catch (e) { /* keep old */ }
}

function fillSources(container, side, nameMap) {
	container.replaceChildren();
	if (!side || side.rows.length === 0) {
		container.append(el('p', 'note', 'Keine Daten.'));
		return;
	}
	const nameOf = (id) => nameMap[id] || names.get(id) || id;
	for (const r of side.rows) {
		const row = el('div', 'row');
		const label = r.recipe ? nameOf(r.recipe) : r.entity ? nameOf(r.entity) : ROW_NAMES[r.type] || r.type;
		row.append(el('span', '', label), el('b', '', fmt(r.quantity)));
		if (r.machine) row.append(el('span', 'sub', nameOf(r.machine)));
		const bar = el('div', 'bar');
		const fill = el('div');
		fill.style.width = (side.total > 0 ? (r.quantity / side.total) * 100 : 0) + '%';
		bar.append(fill);
		row.append(bar);
		container.append(row);
	}
	container.append(el('p', 'note', 'Summe: ' + fmt(side.total)));
}

// ------------------------------------------------------------------------------------------------ chart

function drawChart(canvas, labels, series) {
	const dpr = window.devicePixelRatio || 1;
	const width = canvas.clientWidth, height = canvas.clientHeight;
	if (!width) return;
	canvas.width = width * dpr;
	canvas.height = height * dpr;
	const ctx = canvas.getContext('2d');
	ctx.scale(dpr, dpr);
	ctx.clearRect(0, 0, width, height);

	const left = 50, right = 8, top = 8, bottom = 22;
	const all = series.flatMap((s) => s.values);
	const n = labels.length;
	let min = Math.min(0, ...all), max = Math.max(1, ...all);
	if (max === min) max = min + 1;
	const x = (i) => left + (n > 1 ? (i / (n - 1)) * (width - left - right) : (width - left - right) / 2);
	const y = (v) => top + (1 - (v - min) / (max - min)) * (height - top - bottom);

	ctx.font = '11px system-ui, sans-serif';
	ctx.fillStyle = '#8b919b';
	ctx.strokeStyle = '#383c44';
	ctx.lineWidth = 1;
	ctx.textAlign = 'right';
	for (let i = 0; i <= 4; i++) {
		const v = min + ((max - min) * i) / 4;
		ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(width - right, y(v)); ctx.stroke();
		ctx.fillText(fmt(v), left - 6, y(v) + 4);
	}
	ctx.textAlign = 'center';
	const step = Math.max(1, Math.ceil(n / Math.floor((width - left) / 70)));
	for (let i = 0; i < n; i += step) ctx.fillText(labels[i], x(i), height - 6);

	for (const s of series) {
		ctx.strokeStyle = s.color;
		ctx.lineWidth = 2;
		ctx.beginPath();
		s.values.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))));
		ctx.stroke();
		// The last value belongs to the period in progress.
		if (s.values.length) {
			ctx.fillStyle = s.color;
			ctx.beginPath(); ctx.arc(x(s.values.length - 1), y(s.values[s.values.length - 1]), 3.5, 0, 7); ctx.fill();
		}
	}
	let legend = canvas.nextElementSibling;
	if (!legend || !legend.classList.contains('legend')) {
		legend = el('div', 'legend');
		canvas.after(legend);
	}
	legend.replaceChildren(...series.map((s) => {
		const item = el('span');
		const swatch = el('i');
		swatch.style.background = s.color;
		item.append(swatch, s.name);
		return item;
	}));
	legend.hidden = canvas.hidden;
}

// ------------------------------------------------------------------------------------------------ start

(async () => {
	try {
		const cfg = await getJson('/api/config');
		document.title = cfg.title;
		$('#title').textContent = cfg.title;
		shotEnabled = cfg.screenshot;
		$('#liveTab').hidden = !cfg.screenshot;
	} catch (e) { /* defaults */ }
	connect();
})();
