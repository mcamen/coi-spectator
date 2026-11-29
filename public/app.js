// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const FLOW = { thisMonth: 0, lastMonth: 1, thisYear: 2, lastYear: 3, lifetime: 4 };
const DAYS_PER_MONTH = 30, MONTHS_PER_YEAR = 12, YEARS_PER_QUARTER_CENTURY = 25;
const ROW_NAMES = { import: 'Import', fuel: 'Treibstoff', export: 'Export', construction: 'Bau', unknown: 'Entfernte Mods' };
const COLORS = { produced: '#6fcf7f', consumed: '#ee7a7a', quantity: '#fcca00', stored: '#b8b4aa' };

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
let shownOverviewKey = '';

function iconUrl(id) {
	return '/api/icons/' + encodeURIComponent(id) + '?v=' + sessionId;
}

function connect() {
	const source = new EventSource('/api/events');
	source.addEventListener('state', (event) => {
		state = JSON.parse(event.data);
		render();
	});
	source.addEventListener('anomalies', (event) => onAnomalies(JSON.parse(event.data)));
	source.addEventListener('log', (event) => {
		eventLog = JSON.parse(event.data);
		renderLog();
	});
	source.onerror = () => {
		setConnection(false, 'Verbindung zum Server verloren');
		// The browser reconnects by itself after a dropped connection, but gives up after an error answer such as
		// "too many viewers".
		if (source.readyState === EventSource.CLOSED) setTimeout(connect, 10000);
	};
}

// A viewer who has the page in a background tab causes no requests. Everything catches up when the tab shows again.
const pageHidden = () => document.hidden;
document.addEventListener('visibilitychange', () => {
	if (document.hidden) return;
	refreshAll();
	refreshShot();
	loadPinnedHistory();
	loadDetail();
});

function setConnection(online, text) {
	const conn = $('#conn');
	conn.classList.toggle('off', !online);
	$('span', conn).textContent = text;
}

function render() {
	const info = state.info;
	if (info && info.sessionId !== sessionId) {
		sessionId = info.sessionId;
		pinnedHistory = null;
		pinnedHistoryKey = '';
		heatHistory = null;
		heatKey = '';
		cards.clear();
		$('#cards').replaceChildren();
		tableRows.clear();
		tableOrder = '';
		loadCatalog();
	}
	setConnection(state.online, state.online ? 'live' : state.error);
	renderMissing();
	if (state.online) $('#lastData').textContent = new Date().toLocaleTimeString('de-DE');
	if (info) {
		$('#date').textContent = 'Jahr ' + info.date.split('-')[0] + ' · Monat ' + info.date.split('-')[1] + ' · Tag ' + info.date.split('-')[2];
		const speed = $('#speed');
		speed.textContent = info.isPaused ? 'Pausiert' : info.speed + '×';
		speed.classList.toggle('paused', info.isPaused);
	}
	renderCards();
	// The overview shows the date and the speed, everything else on it changes with refreshAll.
	const overviewKey = info ? info.date + info.isPaused + info.speed : '';
	if (overviewKey !== shownOverviewKey) {
		shownOverviewKey = overviewKey;
		renderOverview();
	}
	if (state.pinned.map((p) => p.id).join(',') !== pinnedHistoryKey) loadPinnedHistory();
	if (openId) updateDetailValues();
}

// False when the running game version does not offer this data (see the server's NEEDED_ROUTES).
function has(key) {
	return !(state && state.missing && state.missing.includes(key));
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
		const shortage = shortageOf(s, state.info);
		const show = Boolean(shortage) && shortage.level !== 'ok';
		card.badge.hidden = !show;
		if (show) {
			card.badge.textContent = '⚠ ' + formatDays(shortage);
			card.badge.className = 'badge level-' + shortage.level;
			card.badge.title = 'Bestand reicht bei aktuellem Verbrauch noch etwa ' + formatDays(shortage);
		}
	});
	updateSparks();
}

// ------------------------------------------------------------------------------------------------ monthly history of pinned products

// Loaded for every viewer, because the sparklines on the cards need it. The server caches it for a few seconds.
let pinnedHistory = null;   // { start, products: { id: { produced, consumed, quantity } } }
let pinnedHistoryKey = '';

async function loadPinnedHistory() {
	if (pageHidden() || !has('history')) return;
	if (!state || state.pinned.length === 0) {
		pinnedHistory = null;
		pinnedHistoryKey = '';
		return;
	}
	const ids = state.pinned.slice(0, 20).map((p) => p.id);
	pinnedHistoryKey = ids.join(',');
	try {
		const h = await getJson('/api/history?ids=' + pinnedHistoryKey + '&resolution=month');
		if (ids.join(',') !== pinnedHistoryKey) return;
		pinnedHistory = h;
		updateSparks();
		renderTrends();
	} catch (e) { /* keep old data */ }
}
setInterval(loadPinnedHistory, 20000);

function updateSparks() {
	if (!pinnedHistory) return;
	for (const [id, card] of cards) {
		const q = pinnedHistory.products[id] && pinnedHistory.products[id].quantity;
		if (q) drawSpark(card.spark, q.slice(-12));
	}
}

function drawSpark(canvas, values) {
	const dpr = window.devicePixelRatio || 1;
	const w = canvas.clientWidth, h = canvas.clientHeight;
	if (!w || values.length < 2) return;
	canvas.width = w * dpr;
	canvas.height = h * dpr;
	const ctx = canvas.getContext('2d');
	ctx.scale(dpr, dpr);
	const max = Math.max(1, ...values);
	const x = (i) => 2 + (i / (values.length - 1)) * (w - 4);
	const y = (v) => h - 3 - (v / max) * (h - 6);
	ctx.strokeStyle = COLORS.quantity;
	ctx.lineWidth = 1.5;
	ctx.beginPath();
	values.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))));
	ctx.stroke();
	ctx.fillStyle = COLORS.quantity;
	ctx.beginPath();
	ctx.arc(x(values.length - 1), y(values[values.length - 1]), 2.5, 0, 7);
	ctx.fill();
}

// ------------------------------------------------------------------------------------------------ trends tab: heatmap and relative stock chart

let hmMetric = 'balance';
let heatHistory = null;
let heatKey = '', heatFetchedAt = 0;
const HEAT_MONTHS = 12;
const PALETTE = ['#fcca00', '#6fcf7f', '#5fb4ff', '#ee7a7a', '#c58cf0', '#5fd6d0', '#ff9f43', '#b0b6c0', '#e87fb4', '#a3d35f'];

$('#hmSwitch').onclick = (event) => {
	if (!event.target.dataset.hm) return;
	hmMetric = event.target.dataset.hm;
	setActive($('#hmSwitch'), 'hm', hmMetric);
	renderHeatmap();
};

function topActiveIds() {
	return catalog.filter((p) => allStats[p.id])
		.map((p) => ({ id: p.id, activity: (flow(allStats[p.id], 'produced', 'lifetime') || 0) + (flow(allStats[p.id], 'consumed', 'lifetime') || 0) }))
		.filter((x) => x.activity > 0)
		.sort((a, b) => b.activity - a.activity)
		.slice(0, 20)
		.map((x) => x.id);
}

async function renderTrends() {
	if (activeTab !== 'trends') return;
	renderTrendChart();
	const ids = topActiveIds();
	const key = ids.join(',');
	if (!has('history')) {
		$('#heatmap').replaceChildren(el('p', 'note', 'Verläufe liefert die laufende Spielversion nicht.'));
		return;
	}
	if (ids.length && (key !== heatKey || Date.now() - heatFetchedAt > 15000)) {
		heatKey = key;
		heatFetchedAt = Date.now();
		try {
			const h = await getJson('/api/history?ids=' + key + '&resolution=month');
			if (key === heatKey) heatHistory = h;
		} catch (e) { /* keep old */ }
	}
	renderHeatmap(ids);
}

function renderHeatmap(ids) {
	ids = ids || topActiveIds();
	const box = $('#heatmap');
	if (!heatHistory || ids.length === 0) {
		box.replaceChildren(el('p', 'note', 'Noch keine Produktionsdaten.'));
		return;
	}
	const h = heatHistory;
	const length = Math.max(...ids.map((id) => (h.products[id] && h.products[id].produced ? h.products[id].produced.length : 0)));
	const first = Math.max(0, length - HEAT_MONTHS);
	const table = el('table', 'heatmap');
	const head = el('tr');
	head.append(el('th'));
	// The year stands above the first column and above every January, so the columns stay narrow.
	for (let i = first; i < length; i++) {
		const [year, month] = addPeriods(h.start, 'month', i).split(' ');
		const th = el('th', 'col');
		th.append(el('small', '', i === first || month === 'M1' ? year : ''), month);
		head.append(th);
	}
	table.append(head);

	for (const id of ids) {
		const series = h.products[id];
		if (!series || !series.produced) continue;
		const value = (i) => hmMetric === 'balance' ? series.produced[i] - series.consumed[i] : series[hmMetric][i];
		let scale = 0;
		for (let i = first; i < length; i++) scale = Math.max(scale, Math.abs(value(i) || 0));
		const tr = el('tr');
		const name = el('th', 'rowname', names.get(id) || id);
		name.onclick = () => openDetail(id, names.get(id) || id);
		tr.append(name);
		for (let i = first; i < length; i++) {
			const v = value(i) || 0;
			const td = el('td', i === length - 1 ? 'last' : '', v === 0 ? '' : fmt(v));
			const t = scale > 0 ? Math.min(1, Math.abs(v) / scale) : 0;
			const positive = hmMetric === 'balance' ? v >= 0 : hmMetric === 'produced';
			if (t > 0) td.style.background = (positive ? 'rgba(111,207,127,' : 'rgba(238,122,122,') + (0.1 + 0.75 * t).toFixed(2) + ')';
			td.title = (names.get(id) || id) + ' · ' + addPeriods(h.start, 'month', i) + ': ' + fmt(v);
			tr.append(td);
		}
		table.append(tr);
	}
	box.replaceChildren(table);
}

function renderTrendChart() {
	const canvas = $('#trendChart');
	const h = pinnedHistory;
	const usable = h ? Object.entries(h.products).filter(([, s]) => s.quantity && Math.max(...s.quantity) > 0).slice(0, PALETTE.length) : [];
	$('#trendEmpty').hidden = usable.length > 0;
	canvas.hidden = usable.length === 0;
	if (usable.length === 0) return;
	const length = Math.max(...usable.map(([, s]) => s.quantity.length));
	const labels = Array.from({ length }, (_, i) => addPeriods(h.start, 'month', i));
	drawChart(canvas, labels, usable.map(([id, s], i) => {
		const max = Math.max(...s.quantity);
		return { name: names.get(id) || id, color: PALETTE[i], values: s.quantity.map((v) => (v / max) * 100) };
	}));
}

function makeCard(product) {
	const root = el('div', 'card');
	const spark = el('canvas', 'spark');
	const top = el('div', 'top');
	const img = el('img');
	img.alt = '';
	img.src = iconUrl(product.id);
	img.onerror = () => img.remove();
	const badge = el('span', 'badge');
	badge.hidden = true;
	top.append(img, el('span', 'name', product.name), badge);
	const qty = el('div', 'qty');
	const bar = el('div', 'bar');
	const fill = el('div');
	bar.append(fill);
	const row = el('div', 'flow');
	const produced = el('span', 'up'), consumed = el('span', 'down'), net = el('span');
	row.append(produced, consumed, net);
	root.append(top, qty, bar, row, spark);
	root.onclick = () => openDetail(product.id, product.name);
	return { root, qty, bar, fill, produced, consumed, net, spark, badge };
}

// ------------------------------------------------------------------------------------------------ tabs

let activeTab = 'overview';
const NEEDS_ALL = ['overview', 'trends', 'all', 'milestones'];
const TABS = ['overview', 'pinned', 'trends', 'milestones', 'all', 'live', 'timelapse'];

// The tab is part of the address (#trends, #milestones …), so a link can open a tab directly.
$('#tabs').onclick = (event) => {
	const tab = event.target.dataset && event.target.dataset.tab;
	if (!tab) return;
	selectTab(tab);
	history.replaceState(null, '', tab === 'overview' ? location.pathname + location.search : '#' + tab);
};
addEventListener('hashchange', () => selectTab(tabFromAddress()));

function tabFromAddress() {
	const tab = location.hash.slice(1);
	return TABS.includes(tab) && !$('[data-tab="' + tab + '"]').hidden ? tab : 'overview';
}

function selectTab(tab) {
	activeTab = tab;
	for (const b of $('#tabs').children) b.classList.toggle('active', b.dataset.tab === tab);
	for (const name of TABS) $('#tab-' + name).hidden = name !== tab;
	onExtrasTab(tab);
	if (NEEDS_ALL.includes(tab)) { renderTable(); renderOverview(); renderTrends(); refreshAll(); }
	if (tab === 'live') refreshShot();
	if (tab === 'pinned') updateSparks();   // they cannot be drawn while the tab is hidden
}

// ------------------------------------------------------------------------------------------------ all products

let catalog = [];
let allStats = {};
let sortKey = 'name', sortDir = 1;

async function loadCatalog() {
	try {
		catalog = (await getJson('/api/products')).products;
		names = new Map(catalog.map((p) => [p.id, p.name]));
		renderAnomalies();   // they may have arrived before the names
		refreshAll();
	} catch (e) { /* retried on next session change */ }
}

async function refreshAll() {
	if (!NEEDS_ALL.includes(activeTab) || pageHidden()) return;
	try {
		allStats = (await getJson('/api/stats')).products;
		renderTable();
		renderOverview();
		renderTrends();
		refreshExtras();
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
	// Rows are kept and only their texts change, so icons do not reload and the table does not flicker.
	for (const { p, v } of rows) {
		const row = tableRow(p);
		TABLE_KEYS.forEach((key, i) => {
			const text = fmt(v[key]);
			if (row.cells[i].textContent !== text) row.cells[i].textContent = text;
		});
		row.cells[TABLE_KEYS.length - 1].className = 'num ' + (v.lastNet > 0 ? 'up' : v.lastNet < 0 ? 'down' : '');
	}
	const order = rows.map(({ p }) => p.id).join(',');
	if (order !== tableOrder) {
		tableOrder = order;
		$('#table tbody').replaceChildren(...rows.map(({ p }) => tableRows.get(p.id).tr));
	}
}

const TABLE_KEYS = ['quantity', 'stored', 'produced', 'consumed', 'lastNet'];
const tableRows = new Map();
let tableOrder = '';

function tableRow(p) {
	let row = tableRows.get(p.id);
	if (!row) {
		const tr = el('tr');
		const name = el('td');
		const img = el('img');
		img.alt = '';
		img.loading = 'lazy';
		img.src = iconUrl(p.id);
		img.onerror = () => img.remove();
		name.append(img, p.name);
		tr.append(name);
		const cells = TABLE_KEYS.map(() => el('td', 'num'));
		tr.append(...cells);
		tr.onclick = () => openDetail(p.id, p.name);
		row = { tr, cells };
		tableRows.set(p.id, row);
	}
	return row;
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

// Top 10 materials by consumption in the selected period, compared with the other month, with the biggest consumer
// (recipe or building) of each material from /api/sources.
const TOP_N = 10;
let top10Consumers = { key: '', fetchedAt: 0, byId: new Map() };

function rowLabel(r, nameMap) {
	const nameOf = (id) => nameMap[id] || names.get(id) || id;
	return r.recipe ? nameOf(r.recipe) : r.entity ? nameOf(r.entity) : ROW_NAMES[r.type] || r.type;
}

async function loadTop10Consumers(ids, per) {
	if (!has('sources')) return;
	const key = per + ':' + ids.join(',');
	if (key === top10Consumers.key && Date.now() - top10Consumers.fetchedAt < 15000) return;
	top10Consumers = { ...top10Consumers, key, fetchedAt: Date.now() };
	try {
		const s = await getJson('/api/sources?ids=' + ids.join(',') + '&period=' + per);
		if (top10Consumers.key !== key) return;
		const byId = new Map();
		for (const id of ids) {
			const side = s.products[id] && s.products[id].consumed;
			if (side && side.rows.length && side.total > 0) {
				const top = side.rows[0];
				byId.set(id, rowLabel(top, s.names || {}) + ' (' + Math.round((top.quantity / side.total) * 100) + ' %)');
			}
		}
		top10Consumers.byId = byId;
		renderOverview();
	} catch (e) { /* show without consumers */ }
}

function renderTop10(rows) {
	const other = ovPeriod === 'thisMonth' ? 'lastMonth' : 'thisMonth';
	$('#ovCompareName').textContent = other === 'lastMonth' ? 'letzter Monat' : 'dieser Monat';
	const compare = (id) => flow(allStats[id], 'consumed', other) || 0;
	const top = rows.filter((r) => r.consumed > 0).sort((a, b) => b.consumed - a.consumed).slice(0, TOP_N);
	const container = $('#ovConsumed');
	container.replaceChildren();
	if (top.length === 0) {
		container.append(el('p', 'note', 'Noch kein Verbrauch.'));
		return;
	}
	loadTop10Consumers(top.map((r) => r.id), ovPeriod);
	const max = Math.max(...top.map((r) => Math.max(r.consumed, compare(r.id))));
	top.forEach((r, i) => {
		const c = compare(r.id);
		const row = el('div', 't10');
		const name = el('span', 't10name');
		name.append(el('span', 't10rank', String(i + 1)), r.name);
		const bars = el('div', 't10bars');
		const a = el('div', 'bar'), af = el('div');
		af.style.width = (r.consumed / max) * 100 + '%';
		a.append(af);
		const b = el('div', 'bar cmp'), bf = el('div');
		bf.style.width = (c / max) * 100 + '%';
		b.append(bf);
		bars.append(a, b);
		const num = el('div', 't10num');
		num.append(el('b', '', fmt(r.consumed)), el('span', '', 'Vgl. ' + fmt(c)));
		row.append(name, bars, num);
		const main = top10Consumers.byId.get(r.id);
		if (main) row.append(el('div', 't10main', 'Hauptverbraucher: ' + main));
		row.onclick = () => openDetail(r.id, r.name);
		container.append(row);
	});
}

// ------------------------------------------------------------------------------------------------ shortages (runway)

// Estimates how long the stock of a product lasts at its current net rate. The rate is the monthly balance divided by
// the elapsed days: of the running month once at least 5 days are over, else of the last month. This is an estimate,
// production and consumption change all the time.
const SHORTAGE_CRITICAL_DAYS = 2;
const SHORTAGE_WARN_DAYS = 10;
const SHORTAGE_LIST_DAYS = 30;
const MIN_DAYS_RUNNING_MONTH = 5;

function netPerDay(stats, info) {
	if (!stats || !info) return null;
	const day = Number(info.date.split('-')[2]);
	const elapsed = day - 0.5;    // the current day is only partly over
	if (elapsed >= MIN_DAYS_RUNNING_MONTH) {
		return ((flow(stats, 'produced', 'thisMonth') || 0) - (flow(stats, 'consumed', 'thisMonth') || 0)) / elapsed;
	}
	return ((flow(stats, 'produced', 'lastMonth') || 0) - (flow(stats, 'consumed', 'lastMonth') || 0)) / DAYS_PER_MONTH;
}

// Products that are made and used right away without a storage, like steam, molten metal or exhaust. Their "stock" is
// only what sits in pipes and machines, so a runway would be meaningless.
function isPassThrough(stats) {
	return stats.storageCapacity === 0 && ((stats.produced && (stats.produced[0] > 0 || stats.produced[1] > 0)) || false);
}

// Returns null when the stock does not shrink. level: empty, critical, warn or ok.
function shortageOf(stats, info) {
	if (!stats || isPassThrough(stats)) return null;
	const rate = netPerDay(stats, info);
	if (rate === null || rate >= -1e-9) return null;
	const quantity = stats.quantity || 0;
	const days = quantity / -rate;
	const level = quantity <= 0 ? 'empty' : days <= SHORTAGE_CRITICAL_DAYS ? 'critical' : days <= SHORTAGE_WARN_DAYS ? 'warn' : 'ok';
	return { days, level, rate, quantity };
}

function formatDays(shortage) {
	if (shortage.level === 'empty') return 'leer';
	if (shortage.days < 1) return '< 1 Tag';
	if (shortage.days > 360) return '> 1 Jahr';
	const text = nf.format(shortage.days);
	return text + (text === '1' ? ' Tag' : ' Tage');
}

const SHORTAGE_BAR = { empty: 'badbar', critical: 'badbar', warn: 'warnbar', ok: 'goodbar' };

function renderShortages(rows) {
	const info = state && state.info;
	const list = rows.map((r) => ({ r, s: shortageOf(allStats[r.id], info) }))
		.filter((x) => x.s && x.s.days <= SHORTAGE_LIST_DAYS)
		.sort((a, b) => a.s.days - b.s.days);
	const container = $('#ovDeficit');
	container.replaceChildren();
	if (list.length === 0) {
		container.append(el('p', 'note', 'Kein Material wird in den nächsten ' + SHORTAGE_LIST_DAYS + ' Tagen knapp.'));
		return list;
	}
	for (const { r, s } of list.slice(0, OVERVIEW_ROWS + 2)) {
		const row = el('div', 'row');
		row.append(el('span', '', r.name), el('b', 'level-' + s.level, formatDays(s)));
		row.append(el('span', 'sub', 'Bestand ' + fmt(s.quantity) + ' · ' + fmt(s.rate) + ' pro Tag'));
		const bar = el('div', 'bar');
		const fill = el('div', SHORTAGE_BAR[s.level]);
		fill.style.width = Math.max(3, 100 - (Math.min(s.days, SHORTAGE_LIST_DAYS) / SHORTAGE_LIST_DAYS) * 100) + '%';
		bar.append(fill);
		row.append(bar);
		row.onclick = () => openDetail(r.id, r.name);
		container.append(row);
	}
	return list;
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
	const nearlyFull = rows.filter((r) => r.capacity > 0 && r.stored / r.capacity >= 0.8)
		.sort((a, b) => b.stored / b.capacity - a.stored / a.capacity);

	const kpis = $('#kpis');
	kpis.replaceChildren();
	if (info) {
		const [year, month, day] = info.date.split('-');
		kpis.append(kpi('Spielzeit', 'J' + year + ' M' + month + ' T' + day));
		kpis.append(kpi('Geschwindigkeit', info.isPaused ? 'Pausiert' : info.speed + '×', info.isPaused));
	}
	kpis.append(kpi('Auffälligkeiten', String(anomalyCount()), anomalyCount() > 0));
	kpis.append(kpi('Freigeschaltete Produkte', String(catalog.length)));
	kpis.append(kpi('Produkte in Bewegung', String(active.length)));
	const shortages = renderShortages(rows);
	const urgent = shortages.filter((x) => x.s.level !== 'ok').length;
	kpis.append(kpi('Engpässe (≤ ' + SHORTAGE_WARN_DAYS + ' Tage)', String(urgent), urgent > 0));
	kpis.append(kpi('Lager fast voll', String(nearlyFull.length), nearlyFull.length > 0));

	const byValue = (key) => rows.filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key])
		.map((r) => ({ id: r.id, name: r.name, value: r[key], text: fmt(r[key]) }));
	fillRanking($('#ovProduced'), byValue('produced'), 'goodbar', 'Noch keine Produktion.');
	renderTop10(rows);
	fillRanking($('#ovFull'), nearlyFull.map((r) => ({
		id: r.id, name: r.name, value: r.stored / r.capacity, text: Math.round((r.stored / r.capacity) * 100) + ' %',
		sub: fmt(r.stored) + ' / ' + fmt(r.capacity),
	})), 'warnbar');
}

// ------------------------------------------------------------------------------------------------ live image

let shotEnabled = false;
function refreshShot() {
	if (!shotEnabled || activeTab !== 'live' || pageHidden()) return;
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
	// The supply chain opens other products while the dialog is already open.
	if (!$('#detail').open) $('#detail').showModal();
	$('#detail').scrollTop = 0;
	updateDetailValues();
	renderDetailAnomaly();
	loadDetail();
	clearInterval(detailTimer);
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
	if (!openId || pageHidden()) return;
	if (!state.stats[openId] && !allStats[openId]) {
		try { allStats = { ...allStats, ...(await getJson('/api/stats?ids=' + openId)).products }; updateDetailValues(); } catch (e) { /* ignore */ }
	}
	loadHistory();
	loadSources();
	loadChain();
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
	if (!has('history')) return;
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
	if (!has('sources')) {
		for (const box of [$('#srcProduced'), $('#srcConsumed')]) box.replaceChildren(el('p', 'note', 'Liefert die laufende Spielversion nicht.'));
		return;
	}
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

	ctx.font = '11px ui-monospace, "Cascadia Mono", Consolas, monospace';
	ctx.fillStyle = '#868b88';
	ctx.strokeStyle = '#2a2d2c';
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
		document.title = cfg.title + ' · Captain of Industry Spectator';
		$('#title').textContent = cfg.title;
		// With a Twitch channel the logo and a button lead to the stream, without one the logo leads to the start.
		if (cfg.twitch) {
			const url = 'https://www.twitch.tv/' + encodeURIComponent(cfg.twitch);
			for (const link of [$('#brandLink'), $('#twitchLink')]) {
				link.href = url;
				link.target = '_blank';
				link.rel = 'noopener';
			}
			$('#brandLink').title = cfg.title + ' auf Twitch';
			$('#twitchLink').hidden = false;
		}
		if (cfg.brandColor) document.documentElement.style.setProperty('--brand', cfg.brandColor);
		shotEnabled = cfg.screenshot;
		$('#liveTab').hidden = !cfg.screenshot;
		$('#timelapseTab').hidden = !cfg.timelapse;
	} catch (e) { /* defaults */ }
	if (tabFromAddress() !== 'overview') selectTab(tabFromAddress());
	connect();
})();
