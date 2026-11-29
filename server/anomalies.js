// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Anomaly detection over all products, with a search for the root cause in the production network.
// A finding is a product that somebody needs and does not get (see run); the comparison with the normal level below
// serves to explain it.
//
// Detection: for every product the recent production and consumption are compared with its own normal level.
//   current = the last two finished months and the running month, the running month weighted by how much of it
//             has passed (a running month at day 6 counts one fifth of a month, not five times its few days)
//   normal  = median of the six finished months before those, spread = robust deviation (MAD) of those months
// The long window and the robust spread keep batch production (0, 26, 0, 13 …) and the first days of a month from
// raising alarms or making findings flicker.
//
// Root cause: starting at the symptom, the producer that lost the most output is looked up in the sources. For a
// recipe its inputs and its other outputs are checked: an input that is empty or itself produced less leads one step
// further upstream, a full storage for an output means the machine is blocked. When the materials show no reason the
// cause lies outside the product data (electricity, workers, maintenance, a paused machine), and the text says so.

const DAYS_PER_MONTH = 30;
const BASELINE_MONTHS = 6;
const MIN_BASELINE_MONTHS = 3;
const CURRENT_MONTHS = 2;         // finished months in the current level, plus the running month
const MIN_BASE = 5;               // below this monthly volume a change is noise
const MIN_DIFF = 4;               // and changes smaller than this, too
const DROP_REL = -0.5, DROP_Z = -1.5;
const SPIKE_REL = 0.6, SPIKE_Z = 1.5;
const RISE_REL = 0.8, RISE_Z = 1.5;   // only for pollution, where more is bad
const STOP_SHARE = 0.05;
const FULL_SHARE = 0.98;
const MAX_DEPTH = 5;
const CRITICAL_DAYS = 2, WARN_DAYS = 10;
const COVERED_MONTHS = 3;         // an output with this much stock does not need its inputs right now
// Causes that mean a material is missing. A drop of steam or a similar product counts only with one of these;
// otherwise the consumers simply need less of it.
const MATERIAL_CAUSES = new Set(['input', 'blocked', 'import', 'entity']);

const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
const pct = (rel) => (rel > 0 ? '+' : '−') + Math.round(Math.abs(rel) * 100) + ' %';

function median(values) {
	const s = [...values].sort((a, b) => a - b);
	const m = Math.floor(s.length / 2);
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function dateParts(date) {
	const [y, m, d] = String(date).split('-').map(Number);
	return { year: y, month: m || 1, day: d || 1 };
}

// Which periods describe "now" and "before" for the rows of the sources, and with which factor they become monthly.
function periodsFor(date) {
	const { month, day } = dateParts(date);
	const elapsed = day - 0.5;
	const yearMonths = month - 1 + elapsed / DAYS_PER_MONTH;
	return {
		elapsed,
		runningWeight: Math.max(0, Math.min(1, elapsed / DAYS_PER_MONTH)),
		// Running month extrapolated to a full month, only once a few days have passed.
		runningScaleSafe: elapsed >= 5 ? DAYS_PER_MONTH / elapsed : 0,
		refPeriod: yearMonths >= 3 ? 'thisYear' : 'lastYear',
		refScale: yearMonths >= 3 ? 1 / yearMonths : 1 / 12,
	};
}

class Analyzer {
	// data: { info, catalog, stats, history, sources: { thisMonth, lastMonth, thisYear, lastYear } } (sources raw)
	constructor(data) {
		this.info = data.info;
		this.stats = data.stats;
		this.history = data.history.products || {};
		this.names = new Map(data.catalog.map((p) => [p.id, p.name]));
		this.kinds = new Map(data.catalog.map((p) => [p.id, p.kind]));
		this.p = periodsFor(data.info.date);
		this.sourceNames = Object.assign({}, ...Object.values(data.sources).map((s) => (s && s.names) || {}));
		this.rowsNow = this.blendRows(data.sources);
		this.rowsRef = this.scaleRows(data.sources[this.p.refPeriod], this.p.refScale);
		if (this.p.refPeriod === 'lastYear' && this.isEmpty(this.rowsRef)) this.rowsRef = this.scaleRows(data.sources.lastMonth, 1);
		this.levels = new Map();
		this.cache = new Map();
	}

	name(id) {
		return this.names.get(id) || this.sourceNames[id] || id;
	}

	// ---------------------------------------------------------------------------------------------- source rows

	scaleRows(sources, factor) {
		const out = {};
		for (const [id, sides] of Object.entries((sources && sources.products) || {})) {
			out[id] = {};
			for (const side of ['produced', 'consumed']) {
				const rows = new Map();
				for (const r of (sides[side] && sides[side].rows) || []) {
					const ref = r.recipe ? 'r:' + r.recipe : r.entity ? 'e:' + r.entity : 't:' + r.type;
					const prev = rows.get(ref) || { ref, quantity: 0, machine: r.machine };
					prev.quantity += r.quantity * factor;
					rows.set(ref, prev);
				}
				out[id][side] = rows;
			}
		}
		return out;
	}

	// Monthly rows of the last month and the running month together, the running month as far as it has passed.
	blendRows(sources) {
		const months = 1 + this.p.runningWeight;
		const last = this.scaleRows(sources.lastMonth, 1 / months);
		const running = this.scaleRows(sources.thisMonth, 1 / months);
		const out = {};
		for (const id of new Set([...Object.keys(last), ...Object.keys(running)])) {
			out[id] = {};
			for (const side of ['produced', 'consumed']) {
				const rows = new Map();
				for (const source of [last[id], running[id]]) {
					for (const r of ((source && source[side]) || new Map()).values()) {
						const prev = rows.get(r.ref) || { ref: r.ref, quantity: 0, machine: r.machine };
						prev.quantity += r.quantity;
						rows.set(r.ref, prev);
					}
				}
				out[id][side] = rows;
			}
		}
		return out;
	}

	isEmpty(rows) {
		return Object.values(rows).every((s) => s.produced.size === 0 && s.consumed.size === 0);
	}

	// Recipes with their inputs and outputs, from the rows of both periods.
	recipe(ref) {
		if (this.cache.has(ref)) return this.cache.get(ref);
		const r = { ref, name: this.sourceNames[ref.slice(2)] || ref.slice(2), machine: '', in: new Set(), out: new Set() };
		for (const rows of [this.rowsNow, this.rowsRef]) {
			for (const [id, sides] of Object.entries(rows)) {
				const made = sides.produced.get(ref), used = sides.consumed.get(ref);
				if (made) { r.out.add(id); r.machine = r.machine || this.sourceNames[made.machine] || ''; }
				if (used) { r.in.add(id); r.machine = r.machine || this.sourceNames[used.machine] || ''; }
			}
		}
		this.cache.set(ref, r);
		return r;
	}

	refName(ref) {
		const id = ref.slice(2);
		if (ref.startsWith('r:')) {
			const r = this.recipe(ref);
			return r.machine || r.name;
		}
		if (ref.startsWith('e:')) return this.sourceNames[id] || id;
		return { import: 'Import', export: 'Export', fuel: 'Fahrzeuge (Treibstoff)', construction: 'Baustellen' }[id] || id;
	}

	// The producer (or consumer) whose monthly quantity changed the most in the given direction.
	biggestChange(id, side, direction) {
		const now = (this.rowsNow[id] && this.rowsNow[id][side]) || new Map();
		const ref = (this.rowsRef[id] && this.rowsRef[id][side]) || new Map();
		let best = null;
		for (const key of new Set([...now.keys(), ...ref.keys()])) {
			const a = (now.get(key) || {}).quantity || 0, b = (ref.get(key) || {}).quantity || 0;
			const delta = (a - b) * direction;
			if (delta > 0 && (!best || delta > best.delta)) best = { ref: key, now: a, before: b, delta };
		}
		return best;
	}

	// ---------------------------------------------------------------------------------------------- detection

	// Current and normal monthly level of one series of one product. Null without enough history.
	level(id, series) {
		const key = id + ':' + series;
		if (this.levels.has(key)) return this.levels.get(key);
		let result = null;
		const values = this.history[id] && this.history[id][series];
		if (values && values.length >= CURRENT_MONTHS + 1) {
			const recent = values.slice(-(CURRENT_MONTHS + 1));
			const current = recent.reduce((a, b) => a + b, 0) / (CURRENT_MONTHS + this.p.runningWeight);
			const window = values.slice(0, -(CURRENT_MONTHS + 1)).slice(-BASELINE_MONTHS);
			if (window.length >= MIN_BASELINE_MONTHS) {
				const base = median(window);
				const mad = median(window.map((v) => Math.abs(v - base))) * 1.4826;
				const spread = Math.max(mad, base * 0.15, 2);
				result = { current, base, rel: base > 0 ? (current - base) / base : 0, z: (current - base) / spread, steady: window.every((v) => v > 0) };
			}
		}
		this.levels.set(key, result);
		return result;
	}

	isPassThrough(id) {
		const s = this.stats[id];
		return s && s.storageCapacity === 0 && (s.produced[0] > 0 || s.produced[1] > 0);
	}

	runway(id) {
		const s = this.stats[id];
		if (!s || !s.produced || this.isPassThrough(id)) return null;
		const rate = this.p.elapsed >= 5 ? (s.produced[0] - s.consumed[0]) / this.p.elapsed : (s.produced[1] - s.consumed[1]) / DAYS_PER_MONTH;
		if (!(rate < -1e-9)) return null;
		const days = (s.quantity || 0) / -rate;
		const level = s.quantity <= 0 ? 'empty' : days <= CRITICAL_DAYS ? 'critical' : days <= WARN_DAYS ? 'warn' : null;
		return level ? { days, level, rate } : null;
	}

	isFull(id) {
		const s = this.stats[id];
		return Boolean(s && s.storageCapacity > 0 && s.stored / s.storageCapacity >= FULL_SHARE);
	}

	productionProblem(id) {
		const l = this.level(id, 'produced');
		if (!l || l.base < MIN_BASE) return null;
		if (l.steady && l.current <= l.base * STOP_SHARE) return { kind: 'stopped', l };
		if (l.rel <= DROP_REL && l.z <= DROP_Z && l.base - l.current >= MIN_DIFF) return { kind: 'drop', l };
		return null;
	}

	demandProblem(id) {
		const l = this.level(id, 'consumed');
		if (!l || l.base < MIN_BASE || l.current - l.base < MIN_DIFF) return null;
		if (!(l.rel >= SPIKE_REL && l.z >= SPIKE_Z)) return null;
		// A growing factory uses more of everything. Only when production does not keep up and the stock shrinks,
		// more consumption is a problem.
		const produced = this.level(id, 'produced');
		const draining = this.runway(id) || !produced || l.current > produced.current * 1.05;
		return draining ? { kind: 'spike', l } : null;
	}

	// ---------------------------------------------------------------------------------------------- root cause

	// Why does this product come out less? Returns the steps from here towards the cause, and the cause itself.
	explainProduction(id, depth, seen) {
		const steps = [];
		const change = this.biggestChange(id, 'produced', -1);
		if (!change) {
			return { steps, cause: { kind: 'unknown', id, text: 'Die Herkunftsdaten zeigen keinen Hersteller, der weniger liefert.' } };
		}
		const rel = change.before > 0 ? (change.now - change.before) / change.before : -1;
		const who = this.refName(change.ref);
		steps.push({ ref: change.ref, text: who + ' ' + pct(rel) });

		if (change.ref.startsWith('t:import')) return { steps, cause: { kind: 'import', ref: change.ref, text: 'Der Import ist zurückgegangen.' } };
		if (change.ref.startsWith('e:')) {
			return { steps, cause: { kind: 'entity', ref: change.ref, text: who + ' liefert weniger. Die Produktdaten nennen keinen Materialgrund (z. B. erschöpftes Vorkommen, fehlende Fahrzeuge, Arbeiter oder Strom).' } };
		}
		if (!change.ref.startsWith('r:')) return { steps, cause: { kind: 'unknown', ref: change.ref, text: who + ' liefert weniger.' } };

		const deeper = this.explainRecipe(change.ref, id, depth, seen);
		return { steps: steps.concat(deeper.steps), cause: deeper.cause };
	}

	// Why does this recipe run less? Checked in this order:
	//   1. an output has a full storage: the machine is blocked. If a buyer of that output takes less, the cause is
	//      followed downstream to that buyer, because the full storage is only the consequence.
	//   2. an input is empty or short, or comes out less while there is no stock to bridge it: followed upstream.
	//   3. otherwise the machine itself runs less for a reason outside the product data.
	explainRecipe(ref, productId, depth, seen) {
		const who = this.refName(ref);
		const recipe = this.recipe(ref);

		for (const out of recipe.out) {
			if (!this.isFull(out)) continue;
			const buyer = this.biggestChange(out, 'consumed', -1);
			const buyerRel = buyer && buyer.before > 0 ? (buyer.now - buyer.before) / buyer.before : 0;
			if (buyer && buyer.ref !== ref && buyerRel <= -0.3) {
				const buyerName = this.refName(buyer.ref);
				const steps = [
					{ id: out, text: this.name(out) + ': Lager voll' },
					{ ref: buyer.ref, text: buyerName + ' nimmt ' + pct(buyerRel) + ' ab' },
				];
				if (buyer.ref.startsWith('r:') && depth < MAX_DEPTH && !seen.has(buyer.ref)) {
					const further = this.explainRecipe(buyer.ref, out, depth + 1, new Set([...seen, out, buyer.ref]));
					if (further.cause.kind !== 'machine') return { steps: steps.concat(further.steps), cause: further.cause };
				}
				return {
					steps,
					cause: {
						kind: 'machine', ref: buyer.ref, blockedBy: out,
						text: buyerName + ' nimmt ' + this.name(out) + ' kaum noch ab, obwohl genug davon da ist. Dadurch ist das Lager voll und '
							+ who + ' steht. Warum ' + buyerName + ' weniger arbeitet, zeigen die Produktdaten nicht: Strom, Arbeiter, Wartung, '
							+ 'Rechenleistung oder eine abgeschaltete Maschine.',
					},
				};
			}
			return { steps: [{ id: out, text: this.name(out) + ': Lager voll' }], cause: { kind: 'blocked', id: out, ref, byProduct: out !== productId, text: 'Lager für ' + this.name(out) + ' ist voll, ' + who + ' kann nichts mehr abgeben' + (out === productId ? '.' : ' (Nebenprodukt).') } };
		}

		// The input in the worst state leads further upstream. An input with stock in store, or a full storage, does
		// not hold a machine back even if less of it is made.
		let worst = null;
		for (const input of recipe.in) {
			if (seen.has(input) || this.isFull(input)) continue;
			const short = this.runway(input);
			const problem = this.productionProblem(input);
			const starving = this.isStarving(input);
			const bridged = !short && !starving && !this.isPassThrough(input) && (this.stats[input] || {}).quantity > 0;
			const empty = starving || (short && short.level === 'empty');
			const rank = empty ? 4 : short && short.level === 'critical' ? 3 : problem && !bridged ? 2 : short ? 1 : 0;
			if (rank > 0 && (!worst || rank > worst.rank)) worst = { input, short, problem, rank, empty };
		}
		if (worst) {
			const label = worst.empty ? (worst.short && worst.short.level === 'empty' ? 'leer' : 'fehlt')
				: worst.problem ? (worst.problem.kind === 'stopped' ? 'Produktion gestoppt' : 'Produktion ' + pct(worst.problem.l.rel))
				: 'reicht noch ' + nf.format(worst.short.days) + ' Tage';
			const steps = [{ id: worst.input, text: this.name(worst.input) + ': ' + label }];
			// A short input whose own production fell is traced on, even below the threshold of a production drop,
			// so one cause does not end up on two cards.
			const inputMade = this.level(worst.input, 'produced');
			const madeLess = inputMade && inputMade.base >= MIN_BASE && inputMade.rel <= -0.25;
			if ((worst.problem || madeLess) && depth < MAX_DEPTH) {
				const deeper = this.explainProduction(worst.input, depth + 1, new Set([...seen, worst.input]));
				return { steps: steps.concat(deeper.steps), cause: deeper.cause };
			}
			const text = worst.empty ? this.name(worst.input) + ' fehlt, ' + who + ' bekommt kein Material.'
				: this.name(worst.input) + ' wird knapp, ' + who + ' bekommt zu wenig Material.';
			return { steps, cause: { kind: 'input', id: worst.input, empty: worst.empty, text } };
		}
		return {
			steps: [],
			cause: {
				kind: 'machine', ref,
				text: who + ' läuft seltener, obwohl Material da ist und kein Lager voll ist. Der Grund liegt außerhalb der Produktdaten: Strom, Arbeiter, Wartung, Rechenleistung oder eine abgeschaltete Maschine.',
			},
		};
	}

	explainDemand(id) {
		const change = this.biggestChange(id, 'consumed', 1);
		if (!change) return { steps: [], cause: { kind: 'unknown', id, text: 'Die Herkunftsdaten zeigen keinen Verbraucher, der mehr braucht.' } };
		const who = this.refName(change.ref);
		const rel = change.before > 0 ? (change.now - change.before) / change.before : 1;
		const perMonth = nf.format(Math.round(change.now)) + ' pro Monat';
		// The rows compare with the average of the year, which smooths more than the monthly baseline. A small change
		// there would read like a contradiction next to the jump of the product, so it is named by its size instead.
		const text = change.before <= 0 ? who + ' verbraucht neu ' + perMonth + '.'
			: rel >= 0.3 ? who + ' verbraucht ' + pct(rel) + ' mehr (' + perMonth + ').'
			: who + ' ist der größte zusätzliche Verbraucher (' + perMonth + ').';
		return { steps: [{ ref: change.ref, text: who + ' ' + (change.before <= 0 ? 'neu' : rel >= 0.3 ? pct(rel) : perMonth) }], cause: { kind: 'demand', ref: change.ref, text } };
	}

	// ---------------------------------------------------------------------------------------------- all anomalies

	// What counts as a finding: somebody needs a product and does not get it, or will not get it soon.
	// A production that drops or stops while nobody misses the product (full storage, no demand, stock enough) is
	// normal throttling and no finding; drops and full storages only show up as steps on the way to a cause.
	//   shortage    a used product is empty or runs out within WARN_DAYS
	//   starvation  the stock is at zero and the consumers work much less than usual: the stock no longer falls,
	//               because there is nothing left to take
	//   flow        steam and other products without storage: only when their drop goes back to a missing material
	//   pollution   clearly more pollution than usual
	run(catalog) {
		const found = [];
		for (const p of catalog) {
			const id = p.id;
			const s = this.stats[id];
			if (!s) continue;
			const name = this.name(id);
			if (this.kinds.get(id) === 'virtual') {
				this.checkPollution(id, name, found);
				continue;
			}
			const used = this.level(id, 'consumed');
			const usedNow = Math.max(s.consumed[0] * this.p.runningScaleSafe, s.consumed[1]);
			const needed = (used && used.base >= MIN_BASE) || usedNow >= MIN_BASE;
			if (!needed) continue;

			if (this.isPassThrough(id)) {
				const production = this.productionProblem(id);
				if (!production) continue;
				const why = this.explainProduction(id, 0, new Set([id]));
				if (!MATERIAL_CAUSES.has(why.cause.kind) || (why.cause.kind === 'blocked' && !why.cause.byProduct)) continue;
				found.push(this.anomaly(id, 'flow', 'bad', name + ': ' + (production.kind === 'stopped' ? 'Produktion gestoppt' : 'Produktion ' + pct(production.l.rel)), production.l, why));
				continue;
			}

			const short = this.runway(id);
			const starving = this.isStarving(id);
			if (!short && !starving) continue;
			if (!this.mattersDownstream(id)) continue;

			const why = this.explainShortage(id);
			let headline, level;
			if (starving && !(short && short.level !== 'empty')) {
				headline = name + ' fehlt: Verbraucher arbeiten ' + pct(used.rel);
				level = 'bad';
			} else if (short.level === 'empty') {
				headline = name + ' ist leer';
				level = 'bad';
			} else {
				headline = name + ' reicht nur noch ' + nf.format(short.days) + ' Tage';
				level = short.level === 'critical' ? 'bad' : 'warn';
			}
			const a = this.anomaly(id, starving ? 'starvation' : 'shortage', level, headline, starving ? used : this.level(id, 'produced'), why);
			a.affects = this.consumersOf(id);
			found.push(a);
		}
		return this.group(found);
	}

	// Practically gone: less than half a normal month of use left, and the consumers already work less than half as
	// much as usual. A few units left over (7 wheat for a mill that needs more per batch) count as missing.
	isStarving(id) {
		const s = this.stats[id];
		const used = this.level(id, 'consumed');
		return Boolean(s && used && used.base >= MIN_BASE && !this.isPassThrough(id)
			&& s.quantity <= used.base * 0.5 && used.current <= used.base * 0.5);
	}

	// Does it matter that this product is missing? Only if somebody downstream needs what is made from it.
	// Settlements, vehicles, construction and exports always need it. A recipe needs it unless everything it makes
	// is covered (nobody uses that output, its storage is full, or there are months of it in stock) or matters to
	// nobody further down. Wheat and flour that run out while there is bread for years are no finding.
	mattersDownstream(id, depth = 0, seen = new Set([id])) {
		if (depth > MAX_DEPTH) return true;
		const consumers = new Set([
			...((this.rowsRef[id] && this.rowsRef[id].consumed) || new Map()).keys(),
			...((this.rowsNow[id] && this.rowsNow[id].consumed) || new Map()).keys(),
		]);
		if (consumers.size === 0) return true;   // no rows to judge by: rather report
		for (const ref of consumers) {
			if (!ref.startsWith('r:')) return true;
			const recipe = this.recipe(ref);
			if (recipe.out.size === 0) return true;
			for (const out of recipe.out) {
				if (out === id || seen.has(out) || this.isCovered(out)) continue;
				seen.add(out);
				if (this.mattersDownstream(out, depth + 1, seen)) return true;
			}
		}
		return false;
	}

	isCovered(id) {
		const s = this.stats[id];
		if (!s) return false;
		if (this.kinds.get(id) === 'virtual') return true;   // pollution is nobody's demand
		if (this.isPassThrough(id)) return false;            // steam and the like are needed all the time
		if (this.isFull(id)) return true;
		const used = this.level(id, 'consumed');
		const perMonth = Math.max(used ? used.base : 0, s.consumed[1], s.consumed[0] * this.p.runningScaleSafe);
		if (perMonth < MIN_BASE) return true;               // nobody uses it
		return s.quantity >= perMonth * COVERED_MONTHS;
	}

	// Why is a product short? Less production first, then more demand, then the plain balance.
	explainShortage(id) {
		const produced = this.level(id, 'produced');
		if (produced && produced.base >= MIN_BASE && produced.rel <= -0.25) {
			return this.explainProduction(id, 0, new Set([id]));
		}
		const used = this.level(id, 'consumed');
		if (used && used.base >= MIN_BASE && used.rel >= 0.3) return this.explainDemand(id);
		const s = this.stats[id];
		const notMade = !(s.produced[1] > 0) && !(produced && produced.base > 0);
		return {
			steps: [],
			cause: {
				kind: 'balance', id, notMade,
				text: notMade ? 'Wird verbraucht, aber nicht hergestellt. Eine Produktion fehlt oder ist noch nicht gebaut.'
					: 'Der Verbrauch ist schon länger höher als die Produktion, der Vorrat geht zu Ende.',
			},
		};
	}

	// Who suffers when the product is missing: the biggest consumers in the normal period.
	consumersOf(id) {
		const rows = [...((this.rowsRef[id] && this.rowsRef[id].consumed) || new Map()).values(), ...((this.rowsNow[id] && this.rowsNow[id].consumed) || new Map()).values()];
		const byRef = new Map();
		for (const r of rows) byRef.set(r.ref, (byRef.get(r.ref) || 0) + r.quantity);
		return [...byRef.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([ref]) => this.refName(ref));
	}

	checkPollution(id, name, found) {
		const l = this.level(id, 'produced');
		if (!(l && l.base >= MIN_BASE && l.rel >= RISE_REL && l.z >= RISE_Z)) return;
		const change = this.biggestChange(id, 'produced', 1);
		const who = change ? this.refName(change.ref) : null;
		found.push(this.anomaly(id, 'pollution', 'warn', name + ' ' + pct(l.rel), l, {
			steps: who ? [{ ref: change.ref, text: who + ' stößt mehr aus' }] : [],
			cause: { kind: 'emitter', ref: change && change.ref, text: who ? 'Größter Anstieg: ' + who + '.' : 'Mehr Ausstoß als sonst.' },
		}));
	}

	// The cause in a few words, for places with little room such as the stream overlay.
	shortCause(cause) {
		const who = cause.ref ? this.refName(cause.ref) : '';
		switch (cause.kind) {
			case 'import': return 'Import zurückgegangen';
			case 'entity': return who + ' liefert weniger';
			case 'blocked': return 'Lager voll: ' + this.name(cause.id) + (cause.byProduct ? ' (Nebenprodukt)' : '');
			case 'machine': return cause.blockedBy ? who + ' nimmt ' + this.name(cause.blockedBy) + ' nicht ab' : who + ' läuft seltener, Material ist da';
			case 'input': return this.name(cause.id) + (cause.empty ? ' fehlt' : ' wird knapp');
			case 'demand': return who + ' braucht mehr';
			case 'balance': return cause.notMade ? 'Wird nicht hergestellt' : 'Verbrauch höher als Produktion';
			case 'emitter': return who ? who + ' stößt mehr aus' : 'Mehr Ausstoß';
			default: return 'Ursache unklar';
		}
	}

	anomaly(id, kind, level, headline, l, why) {
		why.cause.short = this.shortCause(why.cause);
		const severity = { bad: 3, warn: 2, info: 1 }[level];
		const size = l ? Math.min(Math.abs(l.rel), 3) : 1;
		const volume = l ? Math.log10(1 + l.base) : 1;
		return {
			key: kind + ':' + id, id, kind, level, headline,
			current: l ? Math.round(l.current) : null, normal: l ? Math.round(l.base) : null,
			steps: why.steps, cause: why.cause,
			rootKey: why.cause.id ? 'p:' + why.cause.id : why.cause.ref ? why.cause.ref : 'p:' + id,
			score: severity * (1 + size) * (1 + volume),
		};
	}

	// Anomalies with the same root cause belong together: one cause, several symptoms.
	group(found) {
		const groups = new Map();
		for (const a of found) {
			let g = groups.get(a.rootKey);
			if (!g) {
				g = { rootKey: a.rootKey, cause: a.cause, rootId: a.cause.id || null, level: a.level, score: 0, anomalies: [] };
				groups.set(a.rootKey, g);
			}
			g.anomalies.push(a);
			g.score += a.score;
			if ({ bad: 3, warn: 2, info: 1 }[a.level] > { bad: 3, warn: 2, info: 1 }[g.level]) g.level = a.level;
		}
		for (const g of groups.values()) {
			g.anomalies.sort((a, b) => b.score - a.score);
			// The anomaly of the root product itself, if it has one, leads the group.
			const own = g.anomalies.find((a) => a.id === g.rootId && a.level !== 'info');
			g.headline = (own || g.anomalies[0]).headline;
			g.title = g.rootId ? 'Ursache: ' + this.name(g.rootId) : 'Ursache: ' + (g.cause.ref ? this.refName(g.cause.ref) : 'unklar');
		}
		return [...groups.values()].sort((a, b) => b.score - a.score);
	}
}

function detectAnomalies(data) {
	const analyzer = new Analyzer(data);
	return analyzer.run(data.catalog.filter((p) => p.isUnlocked !== false));
}

module.exports = { detectAnomalies };
