// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Builds the production network from /api/v1/products/sources of all products: which recipe turns which products
// into which. The game names a recipe only by its products or by a label, so the inputs and outputs of a recipe are
// found the other way round: a recipe is an input of every product whose consumers list it, and an output of every
// product whose producers list it. No recipe names are parsed.

// Settlement buildings and their modules consume the goods of the population. Their ids start with Settlement or
// Housing; the names are localized, so they are matched as a fallback only.
const SETTLEMENT_ID = /^(Settlement|Housing)/i;
const SETTLEMENT_NAME = /siedlung|wohn|settlement|housing/i;

function refOf(row) {
	if (row.recipe) return 'r:' + row.recipe;
	if (row.entity) return 'e:' + row.entity;
	return 't:' + row.type;
}

function buildFlows(sources) {
	const names = sources.names || {};
	const recipes = {};
	const products = {};
	const recipe = (row) => {
		let r = recipes[row.recipe];
		if (!r) {
			r = recipes[row.recipe] = { name: names[row.recipe] || row.recipe, machine: row.machine ? names[row.machine] || row.machine : '', in: {}, out: {} };
		}
		return r;
	};
	for (const [id, sides] of Object.entries(sources.products || {})) {
		const from = (sides.produced && sides.produced.rows) || [];
		const to = (sides.consumed && sides.consumed.rows) || [];
		products[id] = {
			produced: (sides.produced && sides.produced.total) || 0,
			consumed: (sides.consumed && sides.consumed.total) || 0,
			from: from.map((r) => [refOf(r), r.quantity]),
			to: to.map((r) => [refOf(r), r.quantity]),
		};
		for (const r of from) if (r.recipe) recipe(r).out[id] = (recipe(r).out[id] || 0) + r.quantity;
		for (const r of to) if (r.recipe) recipe(r).in[id] = (recipe(r).in[id] || 0) + r.quantity;
	}
	const entities = {};
	for (const p of Object.values(products)) {
		for (const [ref] of [...p.from, ...p.to]) {
			if (ref.startsWith('e:')) entities[ref.slice(2)] = names[ref.slice(2)] || ref.slice(2);
		}
	}
	return { date: sources.date, period: sources.period, recipes, products, entities };
}

function isSettlement(ref, flows) {
	const id = ref.slice(2);
	if (ref.startsWith('t:')) return false;
	const name = ref.startsWith('r:') ? (flows.recipes[id] || {}).name : flows.entities[id];
	return SETTLEMENT_ID.test(id) || SETTLEMENT_NAME.test(name || '');
}

// What the settlements consumed in the period of the flows, per product.
function settlementNeeds(flows) {
	const needs = [];
	for (const [id, p] of Object.entries(flows.products)) {
		const byRef = p.to.filter(([ref]) => isSettlement(ref, flows));
		const quantity = byRef.reduce((sum, [, q]) => sum + q, 0);
		if (quantity > 0) {
			needs.push({ id, quantity, share: p.consumed > 0 ? quantity / p.consumed : 0, produced: p.produced, consumed: p.consumed });
		}
	}
	return needs.sort((a, b) => b.quantity - a.quantity);
}

module.exports = { buildFlows, settlementNeeds };
