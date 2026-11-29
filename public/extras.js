// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Features on top of app.js, which this file uses (state, catalog, allStats, names, openId, el, fmt, getJson, …):
// missing-data banner, event log, settlement supply, pollution, supply chain, milestones and timelapse.

// ------------------------------------------------------------------------------------------------ missing routes

const MISSING_TEXT = {
	products: 'Produktkatalog', stats: 'Produktwerte', history: 'Verläufe', sources: 'Herkunft und Lieferketten',
	icons: 'Icons', screenshot: 'Live-Bild und Zeitraffer',
};

function renderMissing() {
	const list = (state && state.online && state.missing) || [];
	const banner = $('#missingBanner');
	banner.hidden = list.length === 0;
	if (list.length) {
		banner.textContent = 'Die laufende Spielversion liefert diese Daten nicht: ' + list.map((k) => MISSING_TEXT[k] || k).join(', ')
			+ '. Der Rest des Dashboards funktioniert weiter.';
	}
}

// ------------------------------------------------------------------------------------------------ event log

let eventLog = { events: [] };
const LOG_LEVELS = { good: 'OK', info: 'INFO', warn: 'WARN', bad: 'ALARM' };
const LOG_ROWS = 10;

function gameDateText(date) {
	const [y, m, d] = String(date).split('-');
	return 'J' + y + ' M' + m + ' T' + d;
}

function renderLog() {
	const box = $('#eventLog');
	box.replaceChildren();
	const events = [...eventLog.events].reverse().slice(0, LOG_ROWS);
	if (events.length === 0) {
		box.append(el('p', 'note', 'Noch keine Ereignisse. Sie erscheinen, sobald im Spiel etwas passiert: Engpässe, volle Lager, Freischaltungen, Meilensteine.'));
		return;
	}
	for (const e of events) {
		const row = el('div', 'logrow lvl-' + e.level);
		row.append(el('span', 'logdate', gameDateText(e.date)), el('span', 'loglvl', LOG_LEVELS[e.level] || e.level), el('span', 'logtext', e.text));
		if (e.productId) {
			row.classList.add('click');
			row.onclick = () => openDetail(e.productId, names.get(e.productId) || e.productId);
		}
		box.append(row);
	}
	if (activeTab === 'milestones') renderMilestones();
}

// ------------------------------------------------------------------------------------------------ settlement supply

let settlement = null, settlementAt = 0;

async function loadSettlement() {
	if (activeTab !== 'overview' || pageHidden()) return;
	if (!has('sources')) {
		settlement = { error: true };
		return renderSettlement();
	}
	if (!settlement || Date.now() - settlementAt > 30000) {
		settlementAt = Date.now();
		try {
			settlement = await getJson('/api/settlement');
		} catch (e) {
			settlement = { error: true };
		}
	}
	renderSettlement();
}

function renderSettlement() {
	const box = $('#ovSettlement');
	box.replaceChildren();
	if (!settlement) return;
	if (settlement.error) {
		box.append(el('p', 'note', 'Die Versorgungsdaten sind gerade nicht verfügbar.'));
		return;
	}
	if (settlement.needs.length === 0) {
		box.append(el('p', 'note', 'Im letzten Monat wurde kein Verbrauch von Siedlungen erkannt.'));
		return;
	}
	const head = el('div', 'srow shead');
	head.append(el('span', '', 'Gut'), el('span', 'num', 'Bedarf/Monat'), el('span', 'num', 'Deckung'), el('span', 'num', 'Reichweite'));
	box.append(head);
	const max = Math.max(...settlement.needs.map((n) => n.quantity));
	for (const need of settlement.needs) {
		const name = names.get(need.id) || need.id;
		const coverage = need.consumed > 0 ? need.produced / need.consumed : null;
		const shortage = shortageOf(allStats[need.id], state.info);
		const row = el('div', 'srow');
		const label = el('span', 'sname');
		const img = el('img');
		img.alt = '';
		img.src = iconUrl(need.id);
		img.onerror = () => img.remove();
		label.append(img, name);
		const cov = el('span', 'num ' + (coverage === null ? '' : coverage < 0.95 ? 'level-critical' : coverage < 1.05 ? 'level-warn' : 'up'),
			coverage === null ? '–' : Math.round(coverage * 100) + ' %');
		const run = el('span', 'num ' + (shortage ? 'level-' + shortage.level : ''), shortage ? formatDays(shortage) : 'stabil');
		row.append(label, el('span', 'num', fmt(need.quantity)), cov, run);
		const bar = el('div', 'bar');
		const fill = el('div', 'goodbar');
		fill.style.width = (need.quantity / max) * 100 + '%';
		bar.append(fill);
		row.append(bar);
		row.onclick = () => openDetail(need.id, name);
		box.append(row);
	}
}

// ------------------------------------------------------------------------------------------------ pollution

let pollutionHistory = null, pollutionAt = 0;

function pollutionIds() {
	return catalog.filter((p) => /Pollut/i.test(p.id)).map((p) => p.id);
}

async function loadPollution() {
	if (activeTab !== 'overview' || pageHidden()) return;
	const ids = pollutionIds();
	if (ids.length && has('history') && (!pollutionHistory || Date.now() - pollutionAt > 30000)) {
		pollutionAt = Date.now();
		try {
			pollutionHistory = await getJson('/api/history?ids=' + ids.join(',') + '&resolution=month');
		} catch (e) { /* show without trend */ }
	}
	renderPollution();
}

function renderPollution() {
	const box = $('#ovPollution');
	box.replaceChildren();
	const ids = pollutionIds();
	if (ids.length === 0) {
		box.append(el('p', 'note', 'Keine Verschmutzungsdaten vorhanden.'));
		return;
	}
	for (const id of ids) {
		const s = allStats[id];
		const last = flow(s, 'produced', 'lastMonth') || 0;
		const before = pollutionHistory && pollutionHistory.products[id] && pollutionHistory.products[id].produced;
		const previous = before && before.length >= 3 ? before[before.length - 3] : null;
		const change = previous ? (last - previous) / previous : null;
		const item = el('div', 'pollution');
		item.onclick = () => openDetail(id, names.get(id) || id);
		const top = el('div', 'ptop');
		top.append(el('span', 'pname', names.get(id) || id));
		const value = el('b', '', fmt(last));
		top.append(value);
		item.append(top);
		const sub = el('div', 'sub');
		const percent = change === null ? null : Math.round(change * 100);
		sub.textContent = 'Ausstoß letzter Monat' + (percent === null ? '' : ' · ' + (percent > 0 ? '▲ +' + percent : percent < 0 ? '▼ ' + percent : '± 0') + ' % zum Vormonat');
		sub.className = 'sub ' + (change > 0.02 ? 'down' : change < -0.02 ? 'up' : '');
		item.append(sub);
		if (before && before.length > 2) {
			const canvas = el('canvas', 'spark');
			item.append(canvas);
			requestAnimationFrame(() => drawSparkColored(canvas, before.slice(-13, -1), '#ee7a7a'));
		}
		box.append(item);
	}
}

function drawSparkColored(canvas, values, color) {
	const old = COLORS.quantity;
	COLORS.quantity = color;
	try {
		drawSpark(canvas, values);
	} finally {
		COLORS.quantity = old;
	}
}

// ------------------------------------------------------------------------------------------------ supply chain

let flowsData = null, flowsAt = 0;
const CHAIN_DEPTH = 3;
const CHAIN_PRODUCERS = 3;

async function getFlows() {
	if (!flowsData || Date.now() - flowsAt > 30000) {
		flowsAt = Date.now();
		flowsData = await getJson('/api/flows?period=lastMonth');
	}
	return flowsData;
}

async function loadChain() {
	const id = openId;
	if (!id) return;
	try {
		if (!has('sources')) throw new Error('missing');
		const flows = await getFlows();
		if (id !== openId) return;
		renderChain(flows, id);
	} catch (e) {
		$('#chainUp').replaceChildren(el('p', 'note', 'Die Lieferkette ist gerade nicht verfügbar.'));
		$('#chainDown').replaceChildren();
	}
}

function refName(ref, flows) {
	const id = ref.slice(2);
	if (ref.startsWith('r:')) return (flows.recipes[id] || {}).name || id;
	if (ref.startsWith('e:')) return flows.entities[id] || id;
	return ROW_NAMES[id] || id;
}

function productLink(id, text) {
	const a = el('button', 'plink', text || names.get(id) || id);
	a.onclick = () => openDetail(id, names.get(id) || id);
	return a;
}

// Upstream: product ← recipe (machine) ← its inputs ← their recipes … Cycles end where a product repeats.
function upstream(flows, id, depth, seen) {
	const p = flows.products[id];
	const list = el('ul', 'tree');
	if (!p || p.from.length === 0) {
		list.append(el('li', 'note', 'Keine Herstellung im letzten Monat.'));
		return list;
	}
	for (const [ref, qty] of p.from.slice(0, CHAIN_PRODUCERS)) {
		const li = el('li');
		const line = el('div', 'node');
		const share = p.produced > 0 ? Math.round((qty / p.produced) * 100) + ' %' : '';
		line.append(el('span', 'nkind', ref.startsWith('r:') ? '⚙' : ref.startsWith('e:') ? '■' : '⇄'), el('span', 'nname', refName(ref, flows)), el('span', 'nqty', fmt(qty) + (share ? ' · ' + share : '')));
		if (ref.startsWith('r:') && flows.recipes[ref.slice(2)].machine) line.append(el('span', 'nsub', flows.recipes[ref.slice(2)].machine));
		li.append(line);
		const recipe = ref.startsWith('r:') ? flows.recipes[ref.slice(2)] : null;
		if (recipe && depth < CHAIN_DEPTH) {
			const inputs = el('ul', 'tree');
			for (const [input, used] of Object.entries(recipe.in).sort((a, b) => b[1] - a[1])) {
				const item = el('li');
				const node = el('div', 'node product');
				node.append(productLink(input), el('span', 'nqty', fmt(used)));
				item.append(node);
				if (!seen.has(input) && depth + 1 < CHAIN_DEPTH) item.append(upstream(flows, input, depth + 1, new Set([...seen, input])));
				inputs.append(item);
			}
			li.append(inputs);
		}
		list.append(li);
	}
	if (p.from.length > CHAIN_PRODUCERS) list.append(el('li', 'note', '… und ' + (p.from.length - CHAIN_PRODUCERS) + ' weitere Quellen'));
	return list;
}

// Downstream: product → consumer → what the consumer makes.
function downstream(flows, id) {
	const p = flows.products[id];
	const list = el('ul', 'tree');
	if (!p || p.to.length === 0) {
		list.append(el('li', 'note', 'Kein Verbrauch im letzten Monat.'));
		return list;
	}
	for (const [ref, qty] of p.to.slice(0, 8)) {
		const li = el('li');
		const line = el('div', 'node');
		const share = p.consumed > 0 ? Math.round((qty / p.consumed) * 100) + ' %' : '';
		line.append(el('span', 'nkind', ref.startsWith('r:') ? '⚙' : ref.startsWith('e:') ? '■' : '⇄'), el('span', 'nname', refName(ref, flows)), el('span', 'nqty', fmt(qty) + (share ? ' · ' + share : '')));
		li.append(line);
		const recipe = ref.startsWith('r:') ? flows.recipes[ref.slice(2)] : null;
		if (recipe) {
			const outputs = el('ul', 'tree');
			for (const [output, made] of Object.entries(recipe.out).sort((a, b) => b[1] - a[1])) {
				const item = el('li');
				const node = el('div', 'node product');
				node.append(el('span', 'nkind', '→'), productLink(output), el('span', 'nqty', fmt(made)));
				item.append(node);
				outputs.append(item);
			}
			li.append(outputs);
		}
		list.append(li);
	}
	if (p.to.length > 8) list.append(el('li', 'note', '… und ' + (p.to.length - 8) + ' weitere Verbraucher'));
	return list;
}

function renderChain(flows, id) {
	$('#chainUp').replaceChildren(upstream(flows, id, 0, new Set([id])));
	$('#chainDown').replaceChildren(downstream(flows, id));
}

// ------------------------------------------------------------------------------------------------ milestones and space

const MILESTONES = [1e4, 1e5, 1e6, 1e7, 1e8, 1e9];
const SPACE_RE = /Rocket|Hydrogen|Oxygen|ChemicalFuel|Space|Satellite|Probe|Station/i;
let fullLog = null, fullLogAt = 0;

function milestoneText(v) {
	if (v >= 1e9) return nf.format(v / 1e9) + ' Mrd';
	if (v >= 1e6) return nf.format(v / 1e6) + ' Mio';
	return nf.format(v / 1e3) + ' Tsd';
}

async function loadMilestones() {
	if (activeTab !== 'milestones' || pageHidden()) return;
	if (!fullLog || Date.now() - fullLogAt > 30000) {
		fullLogAt = Date.now();
		try {
			fullLog = await getJson('/api/log');
		} catch (e) { /* use the live part */ }
	}
	renderMilestones();
}

function renderMilestones() {
	const lifetime = (id) => flow(allStats[id], 'produced', 'lifetime') || 0;

	const space = $('#msSpace');
	space.replaceChildren();
	const spaceIds = catalog.filter((p) => SPACE_RE.test(p.id)).map((p) => p.id);
	if (spaceIds.length === 0) {
		space.append(el('p', 'note', 'Noch keine Raumfahrt-Produkte freigeschaltet.'));
	} else {
		const head = el('div', 'srow shead');
		head.append(el('span', '', 'Produkt'), el('span', 'num', 'Bestand'), el('span', 'num', 'Produktion (Monat)'), el('span', 'num', 'Gesamt'));
		space.append(head);
		for (const id of spaceIds) {
			const s = allStats[id] || {};
			const row = el('div', 'srow');
			const label = el('span', 'sname');
			const img = el('img');
			img.alt = '';
			img.src = iconUrl(id);
			img.onerror = () => img.remove();
			label.append(img, names.get(id) || id);
			row.append(label, el('span', 'num', fmt(s.quantity)), el('span', 'num', fmt(flow(s, 'produced', 'lastMonth'))), el('span', 'num', fmt(lifetime(id))));
			row.onclick = () => openDetail(id, names.get(id) || id);
			space.append(row);
		}
	}

	const next = catalog.map((p) => {
		const value = lifetime(p.id);
		const target = MILESTONES.find((m) => m > value);
		return target && value > 0 ? { id: p.id, value, target, progress: value / target } : null;
	}).filter(Boolean).sort((a, b) => b.progress - a.progress).slice(0, 10);
	fillRanking($('#msNext'), next.map((n) => ({
		id: n.id, name: names.get(n.id) || n.id, value: n.progress, text: Math.round(n.progress * 100) + ' %',
		sub: 'noch ' + fmt(n.target - n.value) + ' bis ' + milestoneText(n.target),
	})), 'goodbar', 'Noch keine Produktion.');
	// The bars of this list show progress, not the relation between the rows.
	for (const [i, fill] of [...$('#msNext').querySelectorAll('.bar > div')].entries()) fill.style.width = Math.round(next[i].progress * 100) + '%';

	const reachedBox = $('#msReached');
	reachedBox.replaceChildren();
	const events = ((fullLog && fullLog.events) || eventLog.events).filter((e) => e.kind === 'milestone').reverse().slice(0, 12);
	if (events.length === 0) {
		reachedBox.append(el('p', 'note', 'Noch keine Meilensteine erreicht, seit das Dashboard läuft.'));
	} else {
		for (const e of events) {
			const row = el('div', 'logrow lvl-good click');
			row.append(el('span', 'logdate', gameDateText(e.date)), el('span', 'logtext', e.text.replace(/^Meilenstein: /, '')));
			if (e.productId) row.onclick = () => openDetail(e.productId, names.get(e.productId) || e.productId);
			reachedBox.append(row);
		}
	}

	const top = catalog.map((p) => ({ id: p.id, value: lifetime(p.id) })).filter((x) => x.value > 0)
		.sort((a, b) => b.value - a.value).slice(0, 10);
	fillRanking($('#msLifetime'), top.map((t) => ({ id: t.id, name: names.get(t.id) || t.id, value: t.value, text: fmt(t.value) })), 'goodbar', 'Noch keine Produktion.');
}

// ------------------------------------------------------------------------------------------------ timelapse

let tlFrames = [], tlIndex = 0, tlTimer = null, tlStep = 250, tlAt = 0;

async function loadTimelapse() {
	if (activeTab !== 'timelapse' || pageHidden()) return;
	if (Date.now() - tlAt < 30000 && tlFrames.length) return;
	tlAt = Date.now();
	try {
		const data = await getJson('/api/timelapse');
		const atEnd = tlIndex >= tlFrames.length - 1;
		tlFrames = data.frames;
		const slider = $('#tlSlider');
		slider.max = Math.max(0, tlFrames.length - 1);
		if (atEnd) showFrame(tlFrames.length - 1);
		$('#tlNote').textContent = tlFrames.length
			? tlFrames.length + ' Bilder, ein Bild pro Spielmonat. Es zeigt, worauf die Spielkamera in dem Moment gerichtet war.'
			: 'Noch keine Bilder. Ab jetzt wird jeden Spielmonat ein Bild aufgenommen, solange Spiel und Dashboard laufen.';
	} catch (e) {
		$('#tlNote').textContent = 'Der Zeitraffer ist gerade nicht verfügbar.';
	}
}

function showFrame(i) {
	if (!tlFrames.length) return;
	tlIndex = Math.max(0, Math.min(tlFrames.length - 1, i));
	const frame = tlFrames[tlIndex];
	$('#tlImg').src = '/api/timelapse/' + frame.name;
	$('#tlLabel').textContent = 'Jahr ' + frame.year + ' · Monat ' + frame.month + '   [' + (tlIndex + 1) + '/' + tlFrames.length + ']';
	$('#tlSlider').value = tlIndex;
	// Loads the next picture ahead, so playback does not stutter.
	if (tlFrames[tlIndex + 1]) new Image().src = '/api/timelapse/' + tlFrames[tlIndex + 1].name;
}

function setPlaying(on) {
	clearInterval(tlTimer);
	tlTimer = null;
	$('#tlPlay').textContent = on ? '❚❚ Pause' : '▶ Abspielen';
	if (!on) return;
	if (tlIndex >= tlFrames.length - 1) showFrame(0);
	tlTimer = setInterval(() => {
		if (tlIndex >= tlFrames.length - 1) return setPlaying(false);
		showFrame(tlIndex + 1);
	}, tlStep);
}

$('#tlPlay').onclick = () => setPlaying(!tlTimer);
$('#tlSlider').oninput = (event) => {
	setPlaying(false);
	showFrame(Number(event.target.value));
};
$('#tlSpeed').onclick = (event) => {
	if (!event.target.dataset.ms) return;
	tlStep = Number(event.target.dataset.ms);
	setActive($('#tlSpeed'), 'ms', event.target.dataset.ms);
	if (tlTimer) setPlaying(true);
};

// ------------------------------------------------------------------------------------------------ hooks called by app.js

function onExtrasTab(tab) {
	if (tab !== 'timelapse') setPlaying(false);
	if (tab === 'overview') { loadSettlement(); loadPollution(); renderLog(); renderAnomalies(); }
	if (tab === 'milestones') loadMilestones();
	if (tab === 'timelapse') loadTimelapse();
}

function refreshExtras() {
	if (activeTab === 'overview') { loadSettlement(); loadPollution(); }
	if (activeTab === 'milestones') loadMilestones();
	if (activeTab === 'timelapse') loadTimelapse();
}

// The timelapse tab needs no product data, so it is not refreshed by refreshAll.
setInterval(() => { if (activeTab === 'timelapse') loadTimelapse(); }, 30000);
renderLog();
