// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Stand-in for the game's web API with made-up data, for working on the dashboard while the game is not running.
//   node tools/mock-game.js            (listens on 3999)
//   GAME_URL=http://127.0.0.1:3999 PORT=8082 node server/server.js
// The numbers are invented. They follow small recipe chains, so the supply chain view, the settlement panel and
// the event ticker have something sensible to show. Only the routes the dashboard uses are answered.

const http = require('http');
const fs = require('fs');
const path = require('path');

const port = Number(process.env.MOCK_PORT || 3999);
const icon = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'mesonix-logo.png'));

let seed = 42;
const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

const PRODUCTS = [
	['Wood', 'Holz', 'countable'], ['Coal', 'Kohle', 'loose'], ['IronOre', 'Eisenerz', 'loose'], ['Iron', 'Eisen', 'countable'],
	['Steel', 'Stahl', 'countable'], ['CopperOre', 'Kupfererz', 'loose'], ['Copper', 'Kupfer', 'countable'], ['Water', 'Wasser', 'fluid'],
	['SteamHi', 'Dampf (Hochdruck)', 'fluid'], ['Hydrogen', 'Wasserstoff', 'fluid'], ['Oxygen', 'Sauerstoff', 'fluid'],
	['CrudeOil', 'Rohöl', 'fluid'], ['Diesel', 'Diesel', 'fluid'], ['Corn', 'Mais', 'loose'], ['Flour', 'Mehl', 'loose'],
	['Bread', 'Brot', 'countable'], ['Potato', 'Kartoffel', 'countable'], ['Sand', 'Sand', 'loose'], ['Glass', 'Glas', 'countable'],
	['Rubber', 'Gummi', 'countable'], ['HouseholdGoods', 'Haushaltswaren', 'countable'], ['MedicalSupplies', 'Medizinischer Bedarf', 'countable'],
	['Limestone', 'Kalkstein', 'loose'], ['Cement', 'Zement', 'countable'], ['ConstructionParts', 'Konstruktionsteile', 'countable'],
	['Electronics', 'Elektronik', 'countable'], ['Exhaust', 'Abgas', 'fluid'], ['ChemicalFuel', 'Chemischer Treibstoff', 'countable'],
	['Virtual_PollutedAir', 'Luftverschmutzung', 'virtual'], ['Virtual_PollutedWater', 'Wasserverschmutzung', 'virtual'],
	['WasteWater', 'Abwasser', 'fluid'], ['RocketPart', 'Raketenteile', 'countable'], ['Slag', 'Schlacke', 'loose'],
].map(([id, name, kind]) => ({ id: 'Product_' + id, name, kind, isUnlocked: id !== 'RocketPart' }));
const P = Object.fromEntries(PRODUCTS.map((p) => [p.id.slice(8), p.id]));

// Producers and consumers per month. Recipes have inputs and outputs, entities only one side.
const RECIPES = [
	['IronSmelting', 'Eisenschmelze', 'Hochofen', { IronOre: 2400, Coal: 900 }, { Iron: 1200, Exhaust: 600 }],
	['SteelMaking', 'Eisen + Sauerstoff → Stahl', 'Sauerstoffofen', { Iron: 900, Oxygen: 450 }, { Steel: 800 }],
	['CopperSmelting', 'Kupfererz + Kohle → Kupfer + Schlacke', 'Kupferofen', { CopperOre: 1200, Coal: 400 }, { Copper: 600, Exhaust: 300, Slag: 200 }],
	['Electrolysis', 'Wasser → Wasserstoff + Sauerstoff', 'Elektrolyseur', { Water: 1600 }, { Hydrogen: 800, Oxygen: 800 }],
	['Boiler', 'Wasser + Kohle → Dampf (Hochdruck)', 'Heizkessel', { Water: 2000, Coal: 700 }, { SteamHi: 2000, Exhaust: 700 }],
	['FlourMill', 'Mais → Mehl', 'Mühle', { Corn: 900 }, { Flour: 800 }],
	['Bakery', 'Mehl + Wasser → Brot', 'Bäckerei', { Flour: 800, Water: 200 }, { Bread: 700 }],
	['GlassMaking', 'Sand → Glas', 'Glasschmelze', { Sand: 600 }, { Glass: 300 }],
	['HouseholdGoods', 'Glas + Gummi → Haushaltswaren', 'Montage', { Glass: 250, Rubber: 150 }, { HouseholdGoods: 200 }],
	['Refinery', 'Rohöl → Diesel + Abgas', 'Raffinerie', { CrudeOil: 1500 }, { Diesel: 900, Exhaust: 300 }],
	['CementKiln', 'Kalkstein + Kohle → Zement', 'Zementofen', { Limestone: 800, Coal: 300 }, { Cement: 500 }],
	['ConstructionParts', 'Eisen + Zement → Konstruktionsteile', 'Montage', { Iron: 300, Cement: 450 }, { ConstructionParts: 400 }],
	['Electronics', 'Kupfer + Gummi → Elektronik', 'Montage', { Copper: 500, Rubber: 200 }, { Electronics: 300 }],
	['RocketFuel', 'Wasserstoff + Sauerstoff → Chemischer Treibstoff', 'Chemieanlage', { Hydrogen: 600, Oxygen: 300 }, { ChemicalFuel: 150 }],
	['Smokestack', 'Abgas → Luftverschmutzung', 'Schornstein', { Exhaust: 1900 }, { Virtual_PollutedAir: 1900 }],
	['WasteWaterDump', 'Abwasser → Wasserverschmutzung', 'Abwasserauslass', { WasteWater: 700 }, { Virtual_PollutedWater: 700 }],
];
const ENTITIES = [
	['MineTower', 'Mine', { IronOre: 2400, CopperOre: 1150, Coal: 2000, Sand: 600, Limestone: 820 }, null],
	['Farm', 'Farm', { Corn: 950, Potato: 600 }, null],
	['WaterPump', 'Wasserpumpe', { Water: 3600 }, null],
	['OilRig', 'Ölplattform', { CrudeOil: 1500 }, null],
	['RubberPlant', 'Kautschukplantage', { Rubber: 340 }, null],
	['SettlementFoodModule', 'Lebensmittelmarkt', null, { Bread: 650, Potato: 640 }],
	['SettlementWaterModule', 'Wasserversorgung', null, { Water: 300 }],
	['SettlementHouseholdGoodsModule', 'Haushaltswarenmodul', null, { HouseholdGoods: 190 }],
	['SettlementMedicalModule', 'Klinik', null, { MedicalSupplies: 90 }],
	['SettlementElectronicsModule', 'Unterhaltungselektronikmodul', null, { Electronics: 280 }],
	['SettlementWasteModule', 'Abwasserentsorgung', { WasteWater: 700 }, null],
	['Trucks', 'Fahrzeuge', null, { Diesel: 820 }],
	['Construction', 'Baustellen', null, { ConstructionParts: 380, Steel: 760 }],
	['SlagDump', 'Schlackenhalde', null, { Slag: 190 }],
];
const IMPORTS = { MedicalSupplies: 60, Wood: 200 };

const months = 25;   // 24 finished months and the running one
const growth = (m) => 0.45 + (m / (months - 1)) * 0.55;
const rows = Object.fromEntries(PRODUCTS.map((p) => [p.id, { produced: [], consumed: [] }]));
for (const [id, name, machine, input, output] of RECIPES) {
	for (const [k, q] of Object.entries(input)) rows[P[k]].consumed.push({ type: 'recipe', recipe: 'Recipe_' + id, machine: 'Machine_' + machine, quantity: q });
	for (const [k, q] of Object.entries(output)) rows[P[k]].produced.push({ type: 'recipe', recipe: 'Recipe_' + id, machine: 'Machine_' + machine, quantity: q });
}
for (const [id, , produces, consumes] of ENTITIES) {
	for (const [k, q] of Object.entries(produces || {})) rows[P[k]].produced.push({ type: 'entity', entity: id, quantity: q });
	for (const [k, q] of Object.entries(consumes || {})) rows[P[k]].consumed.push({ type: 'entity', entity: id, quantity: q });
}
for (const [k, q] of Object.entries(IMPORTS)) rows[P[k]].produced.push({ type: 'import', quantity: q });
const NAMES = Object.fromEntries([
	...RECIPES.map(([id, name]) => ['Recipe_' + id, name]),
	...RECIPES.map(([, , machine]) => ['Machine_' + machine, machine]),
	...ENTITIES.map(([id, name]) => [id, name]),
]);

const total = (list) => list.reduce((sum, r) => sum + r.quantity, 0);

// An incident in the last month and the running one: the coal mine delivers little, so the blast furnace and the
// steel plant run short; independently the slag storage is full and blocks the copper smelter.
const INCIDENT = { 'e:MineTower>Product_Coal': 0.15, 'r:Recipe_IronSmelting': 0.35, 'r:Recipe_SteelMaking': 0.4, 'r:Recipe_CopperSmelting': 0.2, 'e:Construction': 0.5,
	// Not a problem: the cement storage is full and the assembly needs less, so the kiln throttles. Must not be reported.
	'r:Recipe_CementKiln': 0.1, 'r:Recipe_ConstructionParts': 0.3 };
const incidentOn = process.env.MOCK_INCIDENT !== '0';

function rowKey(r, productId) {
	return r.recipe ? 'r:' + r.recipe : 'e:' + r.entity + (INCIDENT['e:' + r.entity + '>' + productId] ? '>' + productId : '');
}

// Monthly quantity of one source row in month m (months - 1 is the running month, counted in full here).
function rowAt(r, productId, m) {
	const recent = incidentOn && m >= months - 2;
	const factor = recent ? INCIDENT[rowKey(r, productId)] ?? 1 : 1;
	return Math.round(r.quantity * monthFactor(productId, m) * factor);
}

function sumAt(productId, side, m) {
	return rows[productId][side].reduce((sum, r) => sum + rowAt(r, productId, m), 0);
}

function progress() {
	return (Number(gameInfo().date.split('-')[2]) - 0.5) / 30;
}
const startedAt = Date.now();
const SHORT = { Coal: 0.25, Iron: 0.15, Copper: 0.3, Diesel: 0.4, MedicalSupplies: 2.5 };   // stock in months of consumption, low ones run short

function monthFactor(id, m) {
	return growth(m) * (0.9 + ((id.length * 7 + m * 13) % 10) / 50);
}

function stats(p) {
	const r = rows[p.id];
	const produced = total(r.produced), consumed = total(r.consumed);
	const year = (side) => Array.from({ length: 12 }, (_, i) => sumAt(p.id, side, months - 13 + i)).reduce((a, b) => a + b, 0);
	const stock = Math.round(Math.max(consumed, produced) * (SHORT[p.id.slice(8)] ?? 1.5));
	const drift = (Date.now() - startedAt) / 1000;
	const quantity = Math.max(0, Math.round(stock - (SHORT[p.id.slice(8)] ? drift * consumed / 900 : 0)));
	const full = p.id.endsWith('Slag') || p.id.endsWith('Cement');
	const capacity = p.kind === 'virtual' || p.id.endsWith('SteamHi') ? 0 : full ? quantity : Math.round(stock * 1.6);
	return {
		quantity, stored: Math.min(quantity, capacity), storageCapacity: capacity,
		produced: [Math.round(sumAt(p.id, 'produced', months - 1) * progress()), sumAt(p.id, 'produced', months - 2), year('produced'), year('produced'), Math.round(produced * 40 + (p.id.endsWith('Iron') ? 990000 - 1200 * 40 + drift * 400 : 0))],
		consumed: [Math.round(sumAt(p.id, 'consumed', months - 1) * progress() * (SHORT[p.id.slice(8)] ? 1.6 : 1)), sumAt(p.id, 'consumed', months - 2), year('consumed'), year('consumed'), consumed * 40],
	};
}

function gameInfo() {
	const days = 13 + Math.floor((Date.now() - startedAt) / 3000);
	const monthIndex = 5 + Math.floor(days / 30);
	return { date: (1966 + Math.floor(monthIndex / 12)) + '-' + (monthIndex % 12 + 1) + '-' + (days % 30 + 1), tick: 14151197 + Math.floor((Date.now() - startedAt) / 100) };
}

function catalog(includeLocked) {
	// One product gets unlocked a minute after the start, so the ticker can announce it.
	const unlockedLate = Date.now() - startedAt > 60000;
	return PRODUCTS.map((p) => ({ ...p, isUnlocked: p.isUnlocked || unlockedLate })).filter((p) => includeLocked || p.isUnlocked);
}

const pinnedIds = ['Iron', 'Steel', 'Coal', 'Copper', 'Diesel', 'Bread', 'HouseholdGoods', 'ChemicalFuel', 'Water'].map((k) => P[k]);

function pick(q) {
	const list = catalog(q.get('includeLocked') === 'true');
	if (q.get('ids')) {
		const ids = q.get('ids').split(',');
		return ids.map((id) => list.find((p) => p.id === id)).filter(Boolean);
	}
	return q.get('pinned') === 'true' ? pinnedIds.map((id) => list.find((p) => p.id === id)) : list;
}

const ROUTES = ['/api/v1/game-info', '/api/v1/products', '/api/v1/products/stats', '/api/v1/products/history', '/api/v1/products/sources', '/api/v1/icons/{id}', '/screenshot', '/routes']
	.filter((r) => !(process.env.MOCK_MISSING || '').split(',').includes(r))
	.map((p) => ({ method: 'GET', path: p }));

http.createServer((req, res) => {
	const url = new URL(req.url, 'http://localhost');
	const q = url.searchParams;
	const json = (body) => {
		res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
		res.end(JSON.stringify({ ...gameInfo(), ...body }));
	};
	if (!ROUTES.some((r) => r.path === url.pathname || (r.path.endsWith('{id}') && url.pathname.startsWith(r.path.slice(0, -4))))) {
		res.writeHead(404, { 'Content-Type': 'text/plain' });
		return res.end('No route');
	}
	const list = pick(q);
	switch (url.pathname) {
		case '/routes':
			res.writeHead(200, { 'Content-Type': 'application/json' });
			return res.end(JSON.stringify(ROUTES));
		case '/api/v1/game-info':
			return json({ isPaused: false, speed: 3, gameId: 'mockgame', sessionId: 'mock-session' });
		case '/api/v1/products':
			return json({ products: list, unknownIds: [] });
		case '/api/v1/products/stats':
			return json({ products: Object.fromEntries(list.map((p) => [p.id, stats(p)])), unknownIds: [] });
		case '/api/v1/products/history': {
			const count = Math.min(24, Number(q.get('count') || 12));
			const series = (q.get('series') || 'produced,consumed').split(',');
			const of = (p, s, m) => {
				const r = rows[p.id];
				if (s === 'produced' || s === 'consumed') return Math.round(sumAt(p.id, s, m) * (m === months - 1 ? progress() : 1));
				return Math.round(Math.max(total(r.produced), total(r.consumed)) * (1 + Math.sin(m / 3 + p.id.length) * 0.4) * (s === 'stored' ? 0.8 : 1));
			};
			const slice = (p) => Object.fromEntries(series.map((s) => [s, Array.from({ length: count + 1 }, (_, i) => of(p, s, months - 1 - count + i))]));
			return json({ resolution: q.get('resolution') || 'month', start: '1964-5-1', products: Object.fromEntries(list.map((p) => [p.id, slice(p)])), unknownIds: [] });
		}
		case '/api/v1/products/sources': {
			const period = q.get('period') || 'lastMonth';
			const monthsOf = { thisMonth: [months - 1], lastMonth: [months - 2],
				thisYear: Array.from({ length: 5 }, (_, i) => months - 5 + i), lastYear: Array.from({ length: 12 }, (_, i) => months - 17 + i),
				lifetime: Array.from({ length: months }, (_, i) => i) }[period] || [months - 2];
			const side = (p, key) => {
				const r = rows[p.id][key].map((row) => ({ ...row, quantity: monthsOf.reduce((sum, m) => sum + rowAt(row, p.id, m) * (m === months - 1 ? progress() : 1), 0) }))
					.map((row) => ({ ...row, quantity: Math.round(row.quantity) })).filter((row) => row.quantity > 0).sort((a, b) => b.quantity - a.quantity);
				return { total: total(r), rows: r };
			};
			return json({
				period: q.get('period') || 'lastMonth', names: NAMES, unknownIds: [],
				products: Object.fromEntries(list.map((p) => [p.id, { produced: side(p, 'produced'), consumed: side(p, 'consumed') }])),
			});
		}
		default:
			res.writeHead(200, { 'Content-Type': 'image/png' });
			return res.end(icon);
	}
}).listen(port, '127.0.0.1', () => console.log('Mock game API: http://127.0.0.1:' + port));
