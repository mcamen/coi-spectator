// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Anomalies with their root cause, computed by the server (server/anomalies.js) and pushed live.
// Uses helpers from app.js and extras.js.

let anomalyData = { date: null, groups: [] };
const ANOMALY_LEVELS = { bad: 'ALARM', warn: 'WARN', info: 'INFO' };
const ANOMALY_CARDS = 8;

function onAnomalies(data) {
	anomalyData = data;
	renderAnomalies();
	if (openId) renderDetailAnomaly();
	if (activeTab === 'overview') renderOverview();
}

function anomalyCount() {
	return anomalyData.groups.filter((g) => g.level !== 'info').length;
}

function chainView(anomaly) {
	const chain = el('div', 'achain');
	chain.append(productLink(anomaly.id), el('span', 'astep-text', anomaly.headline.replace(/^[^:]*: /, '')));
	for (const step of anomaly.steps) {
		chain.append(el('span', 'aarrow', '←'));
		if (step.id) {
			const [label, ...rest] = step.text.split(': ');
			chain.append(productLink(step.id, label));
			if (rest.length) chain.append(el('span', 'astep-text', rest.join(': ')));
		} else {
			chain.append(el('span', 'astep-machine', step.text));
		}
	}
	return chain;
}

function anomalyCard(group) {
	const card = el('div', 'acard lvl-' + group.level);
	const head = el('div', 'ahead');
	head.append(el('i', 'alamp'), el('span', 'alevel', ANOMALY_LEVELS[group.level] || group.level), el('span', 'atitle', group.title));
	if (group.anomalies.length > 1) head.append(el('span', 'acount', group.anomalies.length + ' Produkte betroffen'));
	card.append(head);

	const lead = group.anomalies[0];
	const headline = el('div', 'aheadline', group.headline);
	card.append(headline);
	card.append(el('p', 'acause', group.cause.text));

	const list = el('div', 'alist');
	for (const a of group.anomalies.slice(0, 4)) {
		const row = el('div', 'arow');
		row.append(chainView(a));
		if (a.normal !== null) row.append(el('span', 'ametric', 'jetzt ' + fmt(a.current) + ' · normal ' + fmt(a.normal) + ' /Monat'));
		if (a.affects && a.affects.length) row.append(el('span', 'aaffects', 'Betroffen: ' + a.affects.join(', ')));
		list.append(row);
	}
	if (group.anomalies.length > 4) list.append(el('p', 'note', '… und ' + (group.anomalies.length - 4) + ' weitere'));
	card.append(list);
	card.dataset.product = lead.id;
	return card;
}

function renderAnomalies() {
	const box = $('#anomalies');
	if (!box) return;
	box.replaceChildren();
	if (!state || !state.online) {
		box.append(el('p', 'note', 'Keine Verbindung zum Spiel.'));
		return;
	}
	if (!anomalyData.date) {
		box.append(el('p', 'note', 'Die Analyse läuft …'));
		return;
	}
	const groups = anomalyData.groups;
	const serious = groups.filter((g) => g.level !== 'info');
	if (serious.length === 0) {
		const ok = el('div', 'aok');
		ok.append(el('i', 'alamp'), el('span', '', 'Keine Auffälligkeiten. Alle Produkte laufen im Rahmen ihrer normalen Werte.'));
		box.append(ok);
	}
	for (const g of serious.slice(0, ANOMALY_CARDS)) box.append(anomalyCard(g));
	const quiet = groups.filter((g) => g.level === 'info');
	if (quiet.length) {
		const details = el('details', 'ainfo');
		details.append(el('summary', '', quiet.length + ' Hinweis' + (quiet.length > 1 ? 'e' : '') + ' ohne Handlungsbedarf (z. B. volle Lager drosseln die Produktion)'));
		for (const g of quiet) details.append(anomalyCard(g));
		box.append(details);
	}
	if (serious.length > ANOMALY_CARDS) box.append(el('p', 'note', '… und ' + (serious.length - ANOMALY_CARDS) + ' weitere Auffälligkeiten mit geringerer Bedeutung.'));
}

// In the product detail: the anomaly of this product, or the ones it causes.
function renderDetailAnomaly() {
	const box = $('#dAnomaly');
	const own = [], caused = [];
	for (const g of anomalyData.groups) {
		for (const a of g.anomalies) {
			if (a.id === openId) own.push({ g, a });
		}
		if (g.rootId === openId && !g.anomalies.every((a) => a.id === openId)) caused.push(g);
	}
	box.replaceChildren();
	box.hidden = own.length === 0 && caused.length === 0;
	if (box.hidden) return;
	box.className = 'dAnomaly';
	for (const { g, a } of own) {
		const card = el('div', 'acard small lvl-' + a.level);
		const head = el('div', 'ahead');
		head.append(el('i', 'alamp'), el('span', 'alevel', ANOMALY_LEVELS[a.level]), el('span', 'atitle', a.headline));
		card.append(head, chainView(a), el('p', 'acause', g.cause.text));
		if (a.affects && a.affects.length) card.append(el('p', 'aaffects', 'Betroffen: ' + a.affects.join(', ')));
		box.append(card);
	}
	for (const g of caused) {
		const card = el('div', 'acard small lvl-' + g.level);
		const head = el('div', 'ahead');
		head.append(el('i', 'alamp'), el('span', 'alevel', ANOMALY_LEVELS[g.level]), el('span', 'atitle', 'Ist Ursache für: ' + g.anomalies.map((a) => names.get(a.id) || a.id).join(', ')));
		card.append(head, el('p', 'acause', g.cause.text));
		box.append(card);
	}
}
