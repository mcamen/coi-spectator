'use strict';
// Stand-in for the game's web API with made-up data, for working on the dashboard while the game is not running.
//   node tools/mock-game.js            (listens on 3999)
//   GAME_URL=http://127.0.0.1:3999 PORT=8082 node server/server.js
// The numbers are random walks and mean nothing. Only the routes the dashboard uses are answered.

const http = require('http');
const fs = require('fs');
const path = require('path');

const port = Number(process.env.MOCK_PORT || 3999);
const icon = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'mesonix-logo.png'));
const NAMES = ['Holz', 'Kohle', 'Eisenerz', 'Eisen', 'Stahl', 'Kupfer', 'Diesel', 'Gummi', 'Kartoffel', 'Zement', 'Betonplatte',
	'Konstruktionsteile', 'Konstruktionsteile II', 'Fahrzeugteile', 'Wasser', 'Dampf (Hochdruck)', 'Dampf (Niederdruck)', 'Meerwasser',
	'Sole', 'Sauerstoff', 'Abgas', 'Abfall', 'Rohöl', 'Elektronik', 'Glas', 'Sand', 'Kalkstein', 'Schlacke', 'Brot', 'Mikrochips'];
const KINDS = ['countable', 'loose', 'fluid'];

// Deterministic pseudo random numbers, so a reload shows the same picture.
let seed = 42;
const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

const products = NAMES.map((name, i) => {
	const base = 200 + Math.floor(random() * 3000);
	const months = Array.from({ length: 25 }, (_, m) => {
		const produced = Math.round(base * (0.6 + random() * 0.8));
		const consumed = Math.round(base * (0.6 + random() * 0.8));
		return { produced, consumed, quantity: Math.round(base * (1 + Math.sin(m / 3 + i) * 0.8) + random() * 200) };
	});
	const capacity = i % 4 === 3 ? 0 : base * 4;
	return { id: 'Product_Mock' + i, name, kind: KINDS[i % 3], isUnlocked: true, base, months, capacity };
});
// A few products that run dry soon or sit in full storage, so the alarms have something to show.
products[1].months[24] = { produced: 300, consumed: 2400, quantity: 0 };
products[4].months[24] = { produced: 400, consumed: 1900, quantity: 90 };
products[6].months[24] = { produced: 900, consumed: 1500, quantity: 260 };
products[9].capacity = products[9].months[24].quantity;

const pinned = products.slice(0, 15);
const startedAt = Date.now();

function gameInfo() {
	const days = 13 + Math.floor((Date.now() - startedAt) / 4000);
	return { date: '1966-' + (6 + Math.floor(days / 30)) + '-' + (days % 30 + 1), tick: 14151197 + Math.floor((Date.now() - startedAt) / 100) };
}

function pick(query) {
	if (query.get('ids')) {
		const ids = query.get('ids').split(',');
		return products.filter((p) => ids.includes(p.id));
	}
	return query.get('pinned') === 'true' ? pinned : products;
}

function stats(p) {
	const now = p.months[24], last = p.months[23];
	const year = (key) => p.months.slice(13).reduce((sum, m) => sum + m[key], 0);
	const flow = (key) => [Math.round(now[key] * 0.45), last[key], year(key), year(key), p.base * 900];
	return { quantity: now.quantity, stored: Math.min(now.quantity, p.capacity || now.quantity), storageCapacity: p.capacity, produced: flow('produced'), consumed: flow('consumed') };
}

function sources(p, key) {
	const total = p.months[23][key];
	const rows = [
		{ type: 'recipe', quantity: Math.round(total * 0.62), recipe: 'MockRecipe' + key, machine: 'MockMachine' },
		{ type: 'entity', quantity: Math.round(total * 0.27), entity: 'MockBuilding' },
		{ type: key === 'produced' ? 'import' : 'construction', quantity: Math.round(total * 0.11) },
	];
	return { total, rows };
}

const SOURCE_NAMES = { MockRecipeproduced: 'Erz + Kohle → Produkt', MockRecipeconsumed: 'Produkt + Wasser → Folgeprodukt', MockMachine: 'Hochofen II', MockBuilding: 'Siedlung' };

http.createServer((req, res) => {
	const url = new URL(req.url, 'http://localhost');
	const q = url.searchParams;
	const json = (body) => {
		res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
		res.end(JSON.stringify({ ...gameInfo(), ...body }));
	};
	const list = pick(q);
	switch (url.pathname) {
		case '/api/v1/game-info':
			return json({ isPaused: false, speed: 3, gameId: 'mock-game', sessionId: 'mock-session' });
		case '/api/v1/products':
			return json({ products: list.map(({ id, name, kind, isUnlocked }) => ({ id, name, kind, isUnlocked })), unknownIds: [] });
		case '/api/v1/products/stats':
			return json({ products: Object.fromEntries(list.map((p) => [p.id, stats(p)])), unknownIds: [] });
		case '/api/v1/products/history': {
			const count = Math.min(24, Number(q.get('count') || 12));
			const series = (q.get('series') || 'produced,consumed').split(',');
			const slice = (p) => Object.fromEntries(series.map((s) => [s, p.months.slice(24 - count).map((m) => (s === 'stored' ? Math.round(m.quantity * 0.8) : m[s]))]));
			return json({ resolution: q.get('resolution') || 'month', start: '1964-6-1', products: Object.fromEntries(list.map((p) => [p.id, slice(p)])), unknownIds: [] });
		}
		case '/api/v1/products/sources':
			return json({
				period: q.get('period') || 'lastMonth', names: SOURCE_NAMES, unknownIds: [],
				products: Object.fromEntries(list.map((p) => [p.id, { produced: sources(p, 'produced'), consumed: sources(p, 'consumed') }])),
			});
		default:
			if (url.pathname.startsWith('/api/v1/icons/') || url.pathname === '/screenshot') {
				res.writeHead(200, { 'Content-Type': 'image/png' });
				return res.end(icon);
			}
			res.writeHead(404, { 'Content-Type': 'text/plain' });
			res.end('No route in the mock.');
	}
}).listen(port, '127.0.0.1', () => console.log('Mock game API: http://127.0.0.1:' + port));
