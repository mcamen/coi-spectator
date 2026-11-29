// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Stream overlay: compact live values and the event ticker, for an OBS browser source. Everything comes from the
// live event stream, so the overlay sends no further requests besides the icons.

const params = new URLSearchParams(location.search);
const count = params.has('products') ? Number(params.get('products')) : 6;
const fixedIds = (params.get('ids') || '').split(',').filter(Boolean);
const showTicker = params.get('ticker') !== '0';
const mode = fixedIds.length ? 'pinned' : params.get('mode') || 'anomalies';
const anomalyCount = params.has('anomalies') ? Number(params.get('anomalies')) : 3;
document.getElementById(mode === 'pinned' ? 'oanomalies' : 'oproducts').remove();
const scale = Number(params.get('scale')) || 1;
document.documentElement.style.setProperty('--scale', scale);
// Fixed size in pixels from the address; without it the overlay fills the browser source exactly.
for (const side of ['width', 'height']) {
	const px = Number(params.get(side));
	if (px > 0) document.getElementById('overlay').style[side] = px + 'px';
}
if (params.get('layout') === 'row') document.body.classList.add('layout-row');
if (!showTicker) document.getElementById('oticker').remove();

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
const LEVELS = { good: 'OK', info: 'INFO', warn: 'WARN', bad: 'ALARM' };
const TICKER_MS = 20000;   // older events take turns this slowly, a new one shows at once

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

// Same estimate as the dashboard: stock divided by the daily net decrease.
function shortage(s, date) {
	if (!s || !s.produced) return null;
	if (s.storageCapacity === 0 && (s.produced[0] > 0 || s.produced[1] > 0)) return null;   // steam and the like
	const day = Number(String(date).split('-')[2]) - 0.5;
	const rate = day >= 5 ? (s.produced[0] - s.consumed[0]) / day : (s.produced[1] - s.consumed[1]) / 30;
	if (!(rate < -1e-9)) return null;
	const days = (s.quantity || 0) / -rate;
	if (s.quantity <= 0) return { level: 'empty', text: 'LEER' };
	if (days <= 2) return { level: 'critical', text: nf.format(days) + ' T' };
	if (days <= 10) return { level: 'warn', text: nf.format(days) + ' T' };
	return null;
}

let state = null;
let sessionId = '';
const rows = new Map();

function render() {
	const info = state.info;
	// Without the header there is no lamp any more: a lost connection dims the whole overlay instead.
	$('overlay').classList.toggle('offline', !state.online);
	if (mode !== 'pinned') return;   // the product list only exists in this mode
	if (info && info.sessionId !== sessionId) {
		sessionId = info.sessionId;
		rows.clear();
		$('oproducts').replaceChildren();
	}
	const byId = new Map(state.pinned.map((p) => [p.id, p]));
	const ids = (fixedIds.length ? fixedIds : state.pinned.map((p) => p.id)).filter((id) => byId.has(id) || state.stats[id]).slice(0, count);
	const box = $('oproducts');
	for (const [id, row] of rows) {
		if (!ids.includes(id)) {
			row.root.remove();
			rows.delete(id);
		}
	}
	ids.forEach((id, index) => {
		let row = rows.get(id);
		if (!row) {
			const root = el('div', 'oprod');
			const img = el('img');
			img.alt = '';
			img.src = '/api/icons/' + encodeURIComponent(id) + '?v=' + sessionId;
			img.onerror = () => { img.style.visibility = 'hidden'; };
			const name = el('span', 'oname', (byId.get(id) || {}).name || id);
			const net = el('span', 'onet');
			const qty = el('span', 'oqty');
			const badge = el('span', 'obadge');
			root.append(img, name, net, qty, badge);
			row = { root, net, qty, badge };
			rows.set(id, row);
		}
		if (box.children[index] !== row.root) box.insertBefore(row.root, box.children[index] || null);
		const s = state.stats[id];
		row.qty.textContent = fmt(s && s.quantity);
		const net = s ? s.produced[0] - s.consumed[0] : 0;
		row.net.textContent = (net > 0 ? '▲ +' : net < 0 ? '▼ ' : '') + fmt(net);
		row.net.className = 'onet ' + (net > 0 ? 'up' : net < 0 ? 'down' : '');
		const warning = shortage(s, info && info.date);
		row.badge.hidden = !warning;
		if (warning) {
			row.badge.textContent = warning.text;
			row.badge.className = 'obadge level-' + warning.level;
		}
	});
}

// Anomalies: lamp, what happened and the cause, for the most important ones.
// The overlay changes its rows at most once per hold time (60 s, `hold` in the address). Findings that are shown
// keep their row while they last, a freed row takes the next finding, and only a more severe new finding may push a
// milder one out. The server already sends calmly; this keeps a fast factory from reshuffling the stream picture.
const HOLD_MS = (params.has('hold') ? Number(params.get('hold')) : 60) * 1000;
const RANK = { bad: 3, warn: 2, info: 1 };
let shownKeys = [];
let pendingAnomalies = null;
let appliedAt = 0;

function onAnomalies(data) {
	pendingAnomalies = data;
	// The first list, and the change from "nothing" to "something", show at once.
	if (appliedAt === 0 || shownKeys.length === 0 || Date.now() - appliedAt >= HOLD_MS) applyAnomalies();
}

setInterval(() => {
	if (pendingAnomalies && Date.now() - appliedAt >= HOLD_MS) applyAnomalies();
}, 2000);

// Picks the findings for the rows: the shown ones stay where they are, free rows are filled in the server's order.
function pickRows(groups, keys, count) {
	const byKey = new Map(groups.map((g) => [g.rootKey, g]));
	const rows = keys.map((k) => byKey.get(k) || null);
	const rest = groups.filter((g) => !keys.includes(g.rootKey));
	for (const g of rest) {
		const free = rows.indexOf(null);
		if (free >= 0) {
			rows[free] = g;
		} else if (rows.length < count) {
			rows.push(g);
		} else {
			// A more severe finding replaces the mildest row.
			let mildest = -1;
			rows.forEach((r, i) => { if (mildest < 0 || RANK[r.level] < RANK[rows[mildest].level]) mildest = i; });
			if (RANK[g.level] > RANK[rows[mildest].level]) rows[mildest] = g;
		}
	}
	return rows.filter(Boolean).slice(0, count);
}

function applyAnomalies() {
	const data = pendingAnomalies;
	pendingAnomalies = null;
	if (!data) return;
	const groups = data.groups.filter((g) => g.level !== 'info');
	const rows = pickRows(groups, shownKeys, anomalyCount);
	const keys = rows.map((g) => g.rootKey);
	appliedAt = Date.now();
	shownKeys = keys;
	renderAnomalies(data, rows);
}

function renderAnomalies(data, groups) {
	const box = $('oanomalies');
	if (!box) return;
	box.replaceChildren();
	if (data.date && groups.length === 0) {
		const ok = el('div', 'oanom lvl-good');
		ok.append(el('i', 'olamp-s'), el('span', 'otext', 'Keine Auffälligkeiten'));
		box.append(ok);
	}
	for (const g of groups) {
		const row = el('div', 'oanom lvl-' + g.level);
		const text = el('div', 'otext');
		const cause = el('div', 'ocause');
		cause.append(el('b', '', 'Ursache: '), (g.cause.short || g.title.replace(/^Ursache: /, '')) + (g.anomalies.length > 1 ? ' · ' + g.anomalies.length + ' Produkte' : ''));
		text.append(el('div', 'ohl', g.headline), cause);
		const chain = chainText(g);
		if (chain) text.append(el('div', 'ochain', chain));
		row.append(el('i', 'olamp-s'), text);
		box.append(row);
	}
	hideCutRows(box);
}
addEventListener('resize', () => { if ($('oanomalies')) hideCutRows($('oanomalies')); });

// The way from the cause to the symptom, cause first: "Mine −73 % → Kohle → Hochofen −42 % → Eisen".
// The longest chain of the group shows the most. Long chains lose their middle, so cause and symptom stay visible.
const CHAIN_PARTS = 5;

function chainText(group) {
	const a = group.anomalies.reduce((best, x) => (x.steps.length > best.steps.length ? x : best), group.anomalies[0]);
	const productOf = (headline) => headline.split(/: | ist | reicht /)[0];
	const parts = [productOf(a.headline)];
	// The cause line already names the root (machine or product) and the product it concerns; the chain continues
	// from there, so it does not say the same twice.
	const said = group.cause.short || '';
	const label = (step) => (step.id ? step.text.split(': ')[0] : step.text.replace(/ (nimmt|verbraucht|stößt|[−+]\d|neu\b).*$/, ''));
	const steps = [...a.steps];
	let skipped = false;
	while (steps.length && said.includes(label(steps[steps.length - 1]))) {
		steps.pop();
		skipped = true;
	}
	// Who suffers from it, after a double arrow: "→ Kohle ⇒ Hochofen, Kraftwerk".
	const affects = (group.anomalies.find((x) => x.affects && x.affects.length) || {}).affects || [];
	const suffix = affects.length ? ' ⇒ ' + affects.slice(0, 2).join(', ') : '';
	if (skipped && steps.length === 0 && parts[0] === productOf(group.headline)) return suffix ? suffix.trim() : '';
	for (const step of steps) {
		if (step.id) {
			const [name, state] = step.text.split(': ');
			parts.push(/voll/i.test(state || '') ? name + ' (voll)' : /leer/i.test(state || '') ? name + ' (leer)' : name);
		} else {
			// "Metallgießerei nimmt −100 % ab" → "Metallgießerei −100 %", the cause line says the rest.
			parts.push(step.text.replace(/ nimmt (.+) ab$/, ' $1').replace(/ verbraucht /, ' ').replace(/ stößt mehr aus$/, ' ▲'));
		}
	}
	parts.reverse();
	const shown = parts.length > CHAIN_PARTS ? [...parts.slice(0, 2), '…', ...parts.slice(-2)] : parts;
	return (skipped ? '→ ' : '') + shown.join(' → ') + suffix;
}

// A finding that does not fit completely into the fixed box is hidden rather than shown cut in half.
function hideCutRows(box) {
	const bottom = box.getBoundingClientRect().bottom;
	for (const row of box.children) row.style.visibility = row.getBoundingClientRect().bottom > bottom + 0.5 ? 'hidden' : '';
}

// Ticker: shows the newest event, then the recent ones in turn. A new event is shown at once and flashes.
let events = [];
let tickerIndex = 0;
let lastSeen = 0;

function showEvent(e, fresh) {
	const box = $('oticker');
	if (!box) return;
	const text = $('otext');
	text.replaceChildren(el('span', 'lvl lvl-' + e.level, LEVELS[e.level] || e.level), e.text);
	box.classList.remove('fresh', 'scroll');
	void box.offsetWidth;   // restarts the animation
	if (fresh) box.classList.add('fresh');
	if (text.scrollWidth > box.clientWidth) {
		box.style.setProperty('--marquee', Math.max(8, text.scrollWidth / 40) + 's');
		box.classList.add('scroll');
	}
}

function onLog(log) {
	events = log.events.slice(-8);
	const newest = events[events.length - 1];
	if (newest && newest.t > lastSeen) {
		const fresh = lastSeen > 0;
		lastSeen = newest.t;
		tickerIndex = events.length - 1;
		showEvent(newest, fresh);
	} else if (!newest && $('otext')) {
		$('otext').textContent = 'Keine Ereignisse.';
	}
}

setInterval(() => {
	if (events.length < 2) return;
	tickerIndex = (tickerIndex + events.length - 1) % events.length;
	showEvent(events[tickerIndex], false);
}, TICKER_MS);

function connect() {
	const source = new EventSource('/api/events');
	source.addEventListener('state', (event) => {
		state = JSON.parse(event.data);
		render();
	});
	source.addEventListener('log', (event) => onLog(JSON.parse(event.data)));
	source.addEventListener('anomalies', (event) => onAnomalies(JSON.parse(event.data)));
	source.onerror = () => {
		$('overlay').classList.add('offline');
		if (source.readyState === EventSource.CLOSED) setTimeout(connect, 10000);
	};
}
connect();

// The brand color, if the streamer set one.
fetch('/api/config').then((r) => r.json()).then((cfg) => {
	if (cfg.brandColor) document.documentElement.style.setProperty('--brand', cfg.brandColor);
}).catch(() => { /* default color */ });
