'use strict';
// Turns successive snapshots of the game into events for the ticker: a product runs empty or short, a storage is
// full, a product gets unlocked, a production milestone is reached, the year changes, the game pauses.
// The first snapshot of a session is only the baseline, so starting the dashboard does not flood the ticker.

const DAYS_PER_MONTH = 30;
const MIN_DAYS_RUNNING_MONTH = 5;
const CRITICAL_DAYS = 2;
const WARN_DAYS = 10;
const FULL_SHARE = 0.99;
const MILESTONES = [1e4, 1e5, 1e6, 1e7, 1e8, 1e9];
const COOLDOWN_MS = 15 * 60 * 1000;   // the same event for the same product at most every 15 minutes
const GROUP_FROM = 4;                 // from this many events of one kind at once, they become one line
const LIFETIME = 4;                   // index of the lifetime value in a flow series

const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

function amount(v) {
	if (v >= 1e9) return nf.format(v / 1e9) + ' Mrd';
	if (v >= 1e6) return nf.format(v / 1e6) + ' Mio';
	if (v >= 1e3) return nf.format(v / 1e3) + ' Tsd';
	return nf.format(v);
}

function dayOfMonth(date) {
	return Number(String(date).split('-')[2]) || 1;
}

// Same estimate as the shortage panel of the page: stock divided by the daily net decrease.
function runway(stats, date) {
	if (!stats || !stats.produced || !stats.consumed) return null;
	// Made and used right away without a storage (steam, molten metal, exhaust): no stock to run out of.
	if (stats.storageCapacity === 0 && (stats.produced[0] > 0 || stats.produced[1] > 0)) return null;
	const elapsed = dayOfMonth(date) - 0.5;
	const rate = elapsed >= MIN_DAYS_RUNNING_MONTH
		? (stats.produced[0] - stats.consumed[0]) / elapsed
		: (stats.produced[1] - stats.consumed[1]) / DAYS_PER_MONTH;
	if (!(rate < -1e-9)) return null;
	const quantity = stats.quantity || 0;
	const days = quantity / -rate;
	const level = quantity <= 0 ? 'empty' : days <= CRITICAL_DAYS ? 'critical' : days <= WARN_DAYS ? 'warn' : null;
	return { days, level };
}

function daysText(days) {
	if (days < 1) return 'weniger als 1 Tag';
	const text = nf.format(days);
	return text + (text === '1' ? ' Tag' : ' Tage');
}

class Watcher {
	constructor() {
		this.reset();
	}

	reset() {
		this.baseline = null;
		this.cooldown = new Map();
	}

	// snapshot: { info, catalog: [{id, name, isUnlocked}], stats: {id: stats} }. Returns new events, newest last.
	update(snapshot) {
		const { info, catalog, stats } = snapshot;
		const names = new Map(catalog.map((p) => [p.id, p.name]));
		const now = {
			sessionId: info.sessionId,
			year: String(info.date).split('-')[0],
			isPaused: info.isPaused,
			speed: info.speed,
			unlocked: new Set(catalog.filter((p) => p.isUnlocked).map((p) => p.id)),
			level: new Map(),
			full: new Set(),
			milestone: new Map(),
		};
		for (const [id, s] of Object.entries(stats)) {
			const r = runway(s, info.date);
			if (r && r.level) now.level.set(id, { level: r.level, days: r.days });
			if (s.storageCapacity > 0 && s.stored / s.storageCapacity >= FULL_SHARE) now.full.add(id);
			const lifetime = s.produced ? s.produced[LIFETIME] : 0;
			now.milestone.set(id, MILESTONES.filter((m) => lifetime >= m).length);
		}

		const before = this.baseline;
		this.baseline = now;
		if (!before) return [];
		if (before.sessionId !== now.sessionId) {
			this.cooldown.clear();
			return [this.event(info, 'info', 'session', null, 'Spielstand geladen.')];
		}

		const events = [];
		const add = (level, kind, id, text) => {
			const key = kind + ':' + (id || '');
			const last = this.cooldown.get(key);
			if (id && last && Date.now() - last < COOLDOWN_MS) return;
			this.cooldown.set(key, Date.now());
			events.push(this.event(info, level, kind, id, text));
		};

		if (now.year !== before.year) add('good', 'year', null, 'Neues Jahr: ' + now.year + '.');
		if (now.isPaused !== before.isPaused) add('info', 'pause', null, now.isPaused ? 'Das Spiel ist pausiert.' : 'Das Spiel läuft weiter.');
		else if (now.speed !== before.speed && !now.isPaused) add('info', 'speed', null, 'Spielgeschwindigkeit: ' + now.speed + '×.');

		const grouped = (kind, level, ids, one, many) => {
			const fresh = ids.filter((id) => {
				const last = this.cooldown.get(kind + ':' + id);
				return !last || Date.now() - last >= COOLDOWN_MS;
			});
			if (fresh.length >= GROUP_FROM) {
				for (const id of fresh) this.cooldown.set(kind + ':' + id, Date.now());
				const list = fresh.slice(0, 4).map((id) => names.get(id) || id).join(', ');
				events.push(this.event(info, level, kind, null, many(fresh.length, list + (fresh.length > 4 ? ' …' : ''))));
			} else {
				for (const id of fresh) add(level, kind, id, one(id));
			}
		};
		const name = (id) => names.get(id) || id;

		grouped('unlock', 'good', [...now.unlocked].filter((id) => !before.unlocked.has(id)),
			(id) => 'Neu freigeschaltet: ' + name(id) + '.',
			(n, list) => n + ' Produkte freigeschaltet: ' + list + '.');

		const rank = { warn: 1, critical: 2, empty: 3 };
		// Products that reached this level and were better off before.
		const worse = (level) => [...now.level]
			.filter(([id, v]) => v.level === level && (rank[(before.level.get(id) || {}).level] || 0) < rank[level])
			.map(([id]) => id);
		grouped('empty', 'bad', worse('empty'),
			(id) => name(id) + ' ist leer.',
			(n, list) => n + ' Produkte sind leer: ' + list + '.');
		grouped('critical', 'bad', worse('critical'),
			(id) => name(id) + ' reicht nur noch ' + daysText(now.level.get(id).days) + '.',
			(n, list) => n + ' Produkte reichen nur noch wenige Tage: ' + list + '.');
		grouped('warn', 'warn', worse('warn'),
			(id) => name(id) + ' wird knapp: noch etwa ' + daysText(now.level.get(id).days) + '.',
			(n, list) => n + ' Produkte werden knapp: ' + list + '.');
		grouped('recovered', 'good', [...before.level].filter(([id, v]) => (v.level === 'empty' || v.level === 'critical') && !now.level.has(id)).map(([id]) => id),
			(id) => name(id) + ' ist wieder ausreichend vorhanden.',
			(n, list) => n + ' Engpässe behoben: ' + list + '.');
		grouped('full', 'warn', [...now.full].filter((id) => !before.full.has(id)),
			(id) => 'Lager voll: ' + name(id) + '.',
			(n, list) => n + ' Lager sind voll: ' + list + '.');

		for (const [id, reached] of now.milestone) {
			if (reached > (before.milestone.get(id) || 0)) {
				add('good', 'milestone', id, 'Meilenstein: ' + amount(MILESTONES[reached - 1]) + ' ' + name(id) + ' produziert.');
			}
		}
		return events;
	}

	event(info, level, kind, productId, text) {
		return { t: Date.now(), date: info.date, level, kind, productId, text };
	}
}

module.exports = { Watcher, runway, MILESTONES };
