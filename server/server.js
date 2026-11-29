// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Read-only spectator proxy for the Captain of Industry web API.
// Viewers never talk to the game: they only reach this server, which polls the game itself, caches the answers
// and offers a fixed, sanitized set of GET routes. The game's /command route is never forwarded.

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Watcher } = require('./watch');
const { buildFlows, settlementNeeds } = require('./flows');
const { Timelapse } = require('./timelapse');
const { detectAnomalies } = require('./anomalies');

const cfg = {
	game: (process.env.GAME_URL || 'http://127.0.0.1:3073').replace(/\/+$/, ''),
	port: Number(process.env.PORT || 8080),
	host: process.env.HOST || '0.0.0.0',
	pollMs: Number(process.env.POLL_MS || 2000),
	// Branding, neutral unless set: name next to the logo, Twitch channel for the links, own logo file, brand color.
	title: process.env.TITLE || 'CoI Spectator',
	twitchChannel: /^[A-Za-z0-9_]{3,25}$/.test(process.env.TWITCH_CHANNEL || '') ? process.env.TWITCH_CHANNEL : '',
	logo: process.env.LOGO || '',
	brandColor: /^#[0-9a-fA-F]{6}$/.test(process.env.BRAND_COLOR || '') ? process.env.BRAND_COLOR : '',
	screenshot: (process.env.SCREENSHOT || 'on') !== 'off',
	screenshotSize: process.env.SCREENSHOT_SIZE || '960x540',
	trustProxy: process.env.TRUST_PROXY === '1',
	maxStreams: Number(process.env.MAX_STREAMS || 500),
	ratePerMinute: Number(process.env.RATE_PER_MINUTE || 120),
	// off, on (public on the internet) or serve (only inside the own tailnet). See startFunnel.
	funnel: (process.env.FUNNEL || 'off').toLowerCase(),
	funnelHttps: Number(process.env.FUNNEL_HTTPS || 443),
	dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),
	// One screenshot per in-game month for the timelapse. Needs SCREENSHOT on.
	timelapse: (process.env.TIMELAPSE || 'on') !== 'off',
	timelapseSize: process.env.TIMELAPSE_SIZE || '640x360',
	timelapseMax: Number(process.env.TIMELAPSE_MAX || 2000),
	watchMs: Number(process.env.WATCH_MS || 10000),
	anomalyMs: Number(process.env.ANOMALY_MS || 15000),
};
cfg.timelapse = cfg.timelapse && cfg.screenshot;

// ---------------------------------------------------------------------------------------------------------------
// Game access with caching. Identical requests within the TTL share one answer, so the load on the game does not
// depend on the number of viewers.

const cache = new Map();

function gameGet(pathAndQuery, ttlMs, binary) {
	const now = Date.now();
	const entry = cache.get(pathAndQuery);
	if (entry && now - entry.t < ttlMs) {
		return entry.p;
	}
	const p = fetch(cfg.game + pathAndQuery, { signal: AbortSignal.timeout(8000) }).then(async (r) => {
		if (!r.ok) {
			throw Object.assign(new Error('Game answered HTTP ' + r.status), { status: r.status });
		}
		if (binary) {
			return { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || 'application/octet-stream' };
		}
		return r.json();
	});
	const fresh = { t: now, p };
	cache.set(pathAndQuery, fresh);
	p.catch(() => {
		if (cache.get(pathAndQuery) === fresh) {
			cache.delete(pathAndQuery);
		}
	});
	return p;
}

setInterval(() => {
	const limit = Date.now() - 5 * 60 * 1000;
	for (const [key, entry] of cache) {
		if (entry.t < limit) {
			cache.delete(key);
		}
	}
}, 60 * 1000).unref();

// ---------------------------------------------------------------------------------------------------------------
// Input sanitizing. Everything that reaches the game is rebuilt from validated pieces.

const ID_RE = /^[A-Za-z0-9_]{1,80}$/;
const MAX_IDS = 20;

function parseIds(value) {
	if (!value) {
		return null;
	}
	const ids = value.split(',').filter(Boolean);
	if (ids.length === 0 || ids.length > MAX_IDS || !ids.every((id) => ID_RE.test(id))) {
		throw new HttpError(400, 'ids must be 1-' + MAX_IDS + ' comma separated product ids');
	}
	return ids.join(',');
}

function oneOf(value, allowed, fallback) {
	if (value === null || value === undefined || value === '') {
		return fallback;
	}
	if (!allowed.includes(value)) {
		throw new HttpError(400, 'Allowed values: ' + allowed.join(', '));
	}
	return value;
}

class HttpError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

const HISTORY_SETTINGS = {
	day: { series: 'quantity,stored', count: 30 },
	month: { series: 'produced,consumed,quantity', count: 24 },
	year: { series: 'produced,consumed,quantity', count: 20 },
	quarterCentury: { series: 'produced,consumed,quantity', count: 8 },
};

// ---------------------------------------------------------------------------------------------------------------
// Live state, polled once for all viewers and pushed through server-sent events.

let state = { online: false, info: null, pinned: [], stats: {}, missing: [], error: 'Noch keine Verbindung zum Spiel.' };
let statePayload = '';
let lastSessionId = null;
const streams = new Set();

// The game supports only the demo dashboard and screenshots officially, the product routes may change with an update.
// Which routes the running game offers is read from /routes, and the page shows what is missing instead of failing.
const NEEDED_ROUTES = {
	products: '/api/v1/products',
	stats: '/api/v1/products/stats',
	history: '/api/v1/products/history',
	sources: '/api/v1/products/sources',
	icons: '/api/v1/icons/{id}',
	screenshot: '/screenshot',
};
let missing = [];

async function checkRoutes() {
	try {
		const routes = await gameGet('/routes', 60000);
		const have = new Set(routes.map((r) => r.path));
		missing = Object.keys(NEEDED_ROUTES).filter((key) => !have.has(NEEDED_ROUTES[key]));
	} catch (e) {
		// An older or newer game without /routes: assume everything is there, failing requests show up on their own.
		missing = [];
	}
	return missing;
}

function requireRoute(key) {
	if (missing.includes(key)) {
		throw new HttpError(404, 'Diese Daten liefert die laufende Spielversion nicht.');
	}
}

async function poll() {
	try {
		const info = await gameGet('/api/v1/game-info', 0);
		if (lastSessionId !== null && info.sessionId !== lastSessionId) {
			cache.clear();
			icons.clear();
			knownIds = null;
			watcher.reset();
			anomalySeen.clear();
			anomalies = { date: null, groups: [] };
			anomaliesShape = '';
			loadLog(info.gameId);
		}
		if (lastSessionId === null) loadLog(info.gameId);
		lastSessionId = info.sessionId;
		await checkRoutes();
		const optional = (key, request, fallback) => (missing.includes(key) ? Promise.resolve(fallback) : request.catch(() => fallback));
		const [pinned, stats] = await Promise.all([
			optional('products', gameGet('/api/v1/products?pinned=true', 10000), { products: [] }),
			optional('stats', gameGet('/api/v1/products/stats?pinned=true', 0), { products: {} }),
		]);
		state = { online: true, info, pinned: pinned.products, stats: stats.products, missing, error: '' };
		if (cfg.timelapse && !missing.includes('screenshot')) timelapse.onPoll(info);
	} catch (e) {
		state = { ...state, online: false, error: 'Das Spiel ist nicht erreichbar.' };
		console.warn('[poll]', e.message);
	}
	broadcast();
	setTimeout(poll, cfg.pollMs);
}

// ---------------------------------------------------------------------------------------------------------------
// Event log for the ticker, kept per playthrough in data/events/<gameId>.json.

const watcher = new Watcher();
const LOG_SIZE = 100;
const OLD_EVENT_KINDS = new Set(['full', 'warn', 'empty', 'critical', 'recovered']);
let log = [];
let logGameId = null;

function logFile(gameId) {
	return /^[A-Za-z0-9_-]{1,40}$/.test(String(gameId)) ? path.join(cfg.dataDir, 'events', gameId + '.json') : null;
}

function loadLog(gameId) {
	logGameId = gameId;
	log = [];
	try {
		const file = logFile(gameId);
		// Event kinds that are no longer recorded (full storages, plain shortages without relevance check) are left
		// out of older logs, too.
		if (file && fs.existsSync(file)) log = JSON.parse(fs.readFileSync(file, 'utf8')).filter((e) => !OLD_EVENT_KINDS.has(e.kind)).slice(-LOG_SIZE);
	} catch (e) {
		console.warn('[events] Protokoll nicht lesbar:', e.message);
	}
	broadcastLog();
}

function saveLog() {
	const file = logFile(logGameId);
	if (!file) return;
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(log));
	} catch (e) {
		console.warn('[events] Protokoll nicht speicherbar:', e.message);
	}
}

async function watch() {
	try {
		if (state.online && !missing.includes('products') && !missing.includes('stats')) {
			const [catalog, stats] = await Promise.all([
				gameGet('/api/v1/products?includeLocked=true', 30000),
				gameGet('/api/v1/products/stats', 4000),
			]);
			const events = watcher.update({ info: state.info, catalog: catalog.products, stats: stats.products });
			if (events.length) {
				log = log.concat(events).slice(-LOG_SIZE);
				saveLog();
				broadcastLog();
			}
		}
	} catch (e) {
		console.warn('[events]', e.message);
	}
	setTimeout(watch, cfg.watchMs);
}

// ---------------------------------------------------------------------------------------------------------------
// Anomaly detection over all products, see anomalies.js.
//
// What viewers see is calmed down on purpose, the overlay should not twitch with every check:
//   - a finding is shown once it was found in CONFIRM_CHECKS checks in a row (with 15 s checks about 45 s),
//   - it stays until it was missing in RELEASE_CHECKS checks in a row (about 2 minutes),
//   - the published list changes at once only when a finding appears, goes or changes its severity; the numbers in
//     it are refreshed at most every ANOMALY_PUBLISH_MS (1 minute),
//   - the order is by severity and then by first appearance, so the rows do not swap places.
// The same rules decide when a finding goes into the event log and when it is logged as resolved.

let anomalies = { date: null, groups: [] };
let anomaliesPayload = '';
let anomaliesShape = '';
let anomaliesPublishedAt = 0;
const anomalySeen = new Map();   // rootKey -> { count, missed, confirmed, firstSeen, group }
const CONFIRM_CHECKS = Number(process.env.ANOMALY_CONFIRM || 3);
const RELEASE_CHECKS = Number(process.env.ANOMALY_RELEASE || 8);
const PUBLISH_MS = Number(process.env.ANOMALY_PUBLISH_MS || 60000);
const LEVEL_RANK = { bad: 3, warn: 2, info: 1 };

async function checkAnomalies() {
	try {
		const needed = ['products', 'stats', 'history', 'sources'];
		if (state.online && !needed.some((k) => missing.includes(k))) {
			const [catalog, stats, history, ...src] = await Promise.all([
				gameGet('/api/v1/products', 30000),
				gameGet('/api/v1/products/stats', 4000),
				gameGet('/api/v1/products/history?resolution=month&series=produced,consumed&count=10', 30000),
				...['thisMonth', 'lastMonth', 'thisYear', 'lastYear'].map((p) => gameGet('/api/v1/products/sources?period=' + p, 30000)),
			]);
			const groups = detectAnomalies({
				info: state.info, catalog: catalog.products, stats: stats.products, history,
				sources: { thisMonth: src[0], lastMonth: src[1], thisYear: src[2], lastYear: src[3] },
			});
			trackAnomalies(groups);
			publishAnomalies();
		}
	} catch (e) {
		console.warn('[anomalies]', e.message);
	}
	setTimeout(checkAnomalies, cfg.anomalyMs);
}

function trackAnomalies(groups) {
	const now = new Map(groups.map((g) => [g.rootKey, g]));
	const events = [];
	const productOf = (g) => g.rootId || g.anomalies[0].id;
	for (const [key, g] of now) {
		const seen = anomalySeen.get(key) || { count: 0, missed: 0, confirmed: false, firstSeen: Date.now() };
		seen.count++;
		seen.missed = 0;
		seen.group = g;
		anomalySeen.set(key, seen);
		if (!seen.confirmed && seen.count >= CONFIRM_CHECKS) {
			seen.confirmed = true;
			if (g.level !== 'info') {
				const more = g.anomalies.length > 1 ? ' (betrifft ' + g.anomalies.length + ' Produkte)' : '';
				events.push({ t: Date.now(), date: state.info.date, level: g.level, kind: 'anomaly', productId: productOf(g), text: g.headline + ' – ' + g.cause.text + more });
			}
		}
	}
	for (const [key, seen] of anomalySeen) {
		if (now.has(key)) continue;
		seen.count = 0;   // a finding that comes back must be confirmed again
		seen.missed++;
		const limit = seen.confirmed ? RELEASE_CHECKS : 1;
		if (seen.missed >= limit) {
			anomalySeen.delete(key);
			if (seen.confirmed && seen.group.level !== 'info') {
				events.push({ t: Date.now(), date: state.info.date, level: 'good', kind: 'resolved', productId: productOf(seen.group), text: 'Behoben: ' + seen.group.headline + '.' });
			}
		}
	}
	if (events.length) {
		log = log.concat(events).slice(-LOG_SIZE);
		saveLog();
		broadcastLog();
	}
}

function publishAnomalies() {
	const shown = [...anomalySeen.values()].filter((s) => s.confirmed)
		.sort((a, b) => LEVEL_RANK[b.group.level] - LEVEL_RANK[a.group.level] || a.firstSeen - b.firstSeen);
	// Which findings there are and how bad: a change here is published at once, anything else only once a minute.
	const shape = shown.map((s) => s.group.rootKey + '=' + s.group.level).join('|');
	if (shape === anomaliesShape && Date.now() - anomaliesPublishedAt < PUBLISH_MS) return;
	anomaliesShape = shape;
	anomaliesPublishedAt = Date.now();
	anomalies = { date: state.info.date, groups: shown.map((s) => s.group) };
	broadcastAnomalies();
}

function anomaliesMessage() {
	return 'event: anomalies\ndata: ' + JSON.stringify(anomalies) + '\n\n';
}

function broadcastAnomalies() {
	const payload = anomaliesMessage();
	if (payload === anomaliesPayload) return;
	anomaliesPayload = payload;
	for (const res of streams) res.write(payload);
}

function logPayload() {
	return 'event: log\ndata: ' + JSON.stringify({ gameId: logGameId, events: log.slice(-30) }) + '\n\n';
}

function broadcastLog() {
	const payload = logPayload();
	for (const res of streams) res.write(payload);
}

// ---------------------------------------------------------------------------------------------------------------
// Production network and settlement needs, built from the sources of all products.

const PERIODS = ['thisMonth', 'lastMonth', 'thisYear', 'lastYear', 'lifetime'];
const flowsCache = new Map();

async function flowsFor(period) {
	requireRoute('sources');
	const sources = await gameGet('/api/v1/products/sources?period=' + period, 30000);
	let entry = flowsCache.get(period);
	if (!entry || entry.sources !== sources) {
		entry = { sources, flows: buildFlows(sources) };
		flowsCache.set(period, entry);
	}
	return entry.flows;
}

const timelapse = new Timelapse({
	dir: path.join(cfg.dataDir, 'timelapse'),
	maxFrames: cfg.timelapseMax,
	capture: async () => {
		const [w, h] = cfg.timelapseSize.split('x').map(Number);
		const r = await fetch(cfg.game + '/screenshot?width=' + w + '&height=' + h, { signal: AbortSignal.timeout(15000) });
		if (!r.ok) throw new Error('Screenshot HTTP ' + r.status);
		return Buffer.from(await r.arrayBuffer());
	},
});

// Viewers only get a message when something changed, so a paused game costs no bandwidth.
function broadcast() {
	const payload = 'event: state\ndata: ' + JSON.stringify(state) + '\n\n';
	if (payload === statePayload) {
		return;
	}
	statePayload = payload;
	for (const res of streams) {
		res.write(payload);
	}
}

setInterval(() => {
	for (const res of streams) {
		res.write(': keepalive\n\n');
	}
}, 25000).unref();

// ---------------------------------------------------------------------------------------------------------------
// Rate limit per client for everything except the event stream.

const buckets = new Map();

function clientIp(req) {
	if (cfg.trustProxy) {
		const forwarded = req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
		if (forwarded) {
			return forwarded;
		}
	}
	return req.socket.remoteAddress;
}

// Requests from this machine are not limited. They come from the streamer, or from a tunnel that does not pass the
// address of the viewer on. Limiting those would lock all viewers out together, because they would share one bucket.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function allowed(req) {
	const ip = clientIp(req);
	if (LOOPBACK.has(ip)) {
		return true;
	}
	const minute = Math.floor(Date.now() / 60000);
	const bucket = buckets.get(ip);
	if (!bucket || bucket.minute !== minute) {
		buckets.set(ip, { minute, count: 1 });
		return true;
	}
	return ++bucket.count <= cfg.ratePerMinute;
}

setInterval(() => {
	const minute = Math.floor(Date.now() / 60000);
	for (const [ip, bucket] of buckets) {
		if (bucket.minute < minute) {
			buckets.delete(ip);
		}
	}
}, 60000).unref();

// ---------------------------------------------------------------------------------------------------------------
// Routes

const publicDir = path.join(__dirname, '..', 'public');
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
};

function acceptsGzip(res) {
	return /\bgzip\b/.test((res.req && res.req.headers['accept-encoding']) || '');
}

// Cached answers of the game are the same object for every viewer, so they are serialized and compressed once.
const encoded = new WeakMap();

function sendJson(res, status, body) {
	let entry = encoded.get(body);
	if (!entry) {
		const text = Buffer.from(JSON.stringify(body));
		entry = { text, gzip: text.length > 1024 ? zlib.gzipSync(text) : null };
		encoded.set(body, entry);
	}
	const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
	if (entry.gzip && acceptsGzip(res)) {
		res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' });
		return res.end(entry.gzip);
	}
	res.writeHead(status, headers);
	res.end(entry.text);
}

// Icons are requested by the hundreds when the product table opens, so they do not count against the rate limit.
// To keep that safe only ids of the product catalog reach the game, and every icon is fetched once per session.
const icons = new Map();
let knownIds = null;

async function sendIcon(id, res) {
	if (!ID_RE.test(id)) {
		throw new HttpError(400, 'Invalid id');
	}
	if (!knownIds) {
		const catalog = await gameGet('/api/v1/products?includeLocked=true', 60000);
		knownIds = new Set(catalog.products.map((p) => p.id));
	}
	if (!knownIds.has(id)) {
		throw new HttpError(404, 'Unknown icon');
	}
	if (!icons.has(id)) {
		const request = fetch(cfg.game + '/api/v1/icons/' + id, { signal: AbortSignal.timeout(8000) }).then(async (r) => {
			return r.ok ? { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || 'image/png' } : null;
		}).catch(() => {
			icons.delete(id);   // the game did not answer, try again next time
			return null;
		});
		icons.set(id, request);
	}
	const icon = await icons.get(id);
	if (!icon) {
		throw new HttpError(404, 'No icon');
	}
	res.writeHead(200, { 'Content-Type': icon.type, 'Cache-Control': 'public, max-age=86400' });
	res.end(icon.buf);
}

// The logo from LOGO (a png, svg, jpg or webp file, relative to the project folder or absolute), else the neutral one.
const LOGO_TYPES = { '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const logoFile = (() => {
	const fallback = path.join(publicDir, 'assets', 'logo.svg');
	if (!cfg.logo) return fallback;
	const file = path.resolve(path.join(__dirname, '..'), cfg.logo);
	if (LOGO_TYPES[path.extname(file).toLowerCase()] && fs.existsSync(file)) return file;
	console.warn('[logo] ' + cfg.logo + ' ist keine Bilddatei (png, svg, jpg, webp) oder fehlt, nehme das Standardlogo.');
	return fallback;
})();

function sendLogo(res) {
	res.writeHead(200, { 'Content-Type': LOGO_TYPES[path.extname(logoFile).toLowerCase()], 'Cache-Control': 'public, max-age=3600' });
	fs.createReadStream(logoFile).pipe(res);
}

async function handleApi(url, req, res) {
	const q = url.searchParams;
	const route = url.pathname;

	if (route === '/api/events') {
		if (streams.size >= cfg.maxStreams) {
			throw new HttpError(503, 'Zu viele Zuschauer verbunden.');
		}
		res.writeHead(200, {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-store',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
		});
		res.write('retry: 3000\nevent: state\ndata: ' + JSON.stringify(state) + '\n\n');
		res.write(logPayload());
		res.write(anomaliesMessage());
		streams.add(res);
		req.on('close', () => streams.delete(res));
		return;
	}
	if (route === '/api/logo') {
		return sendLogo(res);
	}
	if (route.startsWith('/api/icons/')) {
		requireRoute('icons');
		return sendIcon(route.slice('/api/icons/'.length), res);
	}
	// Timelapse frames never change, the browser caches them, so they do not count against the rate limit either.
	if (route.startsWith('/api/timelapse/')) {
		const file = state.info && timelapse.file(state.info.gameId, route.slice('/api/timelapse/'.length));
		if (!file) throw new HttpError(404, 'Kein solches Bild.');
		res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400, immutable' });
		return fs.createReadStream(file).pipe(res);
	}
	if (!allowed(req)) {
		throw new HttpError(429, 'Zu viele Anfragen.');
	}

	switch (route) {
		case '/api/config':
			return sendJson(res, 200, {
				title: cfg.title, twitch: cfg.twitchChannel, brandColor: cfg.brandColor,
				screenshot: cfg.screenshot, timelapse: cfg.timelapse, pollMs: cfg.pollMs,
			});
		case '/api/state':
			return sendJson(res, 200, state);
		case '/api/log':
			return sendJson(res, 200, { gameId: logGameId, events: log });
		case '/api/anomalies':
			return sendJson(res, 200, anomalies);
		case '/api/products':
			requireRoute('products');
			return sendJson(res, 200, await gameGet('/api/v1/products', 30000));
		case '/api/flows':
			return sendJson(res, 200, await flowsFor(oneOf(q.get('period'), PERIODS, 'lastMonth')));
		case '/api/settlement': {
			const flows = await flowsFor('lastMonth');
			return sendJson(res, 200, { date: flows.date, period: 'lastMonth', needs: settlementNeeds(flows) });
		}
		case '/api/timelapse':
			if (!cfg.timelapse) throw new HttpError(404, 'Der Zeitraffer ist ausgeschaltet.');
			return sendJson(res, 200, { gameId: state.info ? state.info.gameId : null, frames: state.info ? timelapse.list(state.info.gameId) : [] });
		case '/api/stats': {
			requireRoute('stats');
			const ids = parseIds(q.get('ids'));
			return sendJson(res, 200, await gameGet('/api/v1/products/stats' + (ids ? '?ids=' + ids : ''), 4000));
		}
		case '/api/history': {
			requireRoute('history');
			const ids = parseIds(q.get('ids'));
			if (!ids) {
				throw new HttpError(400, 'ids is required');
			}
			const resolution = oneOf(q.get('resolution'), Object.keys(HISTORY_SETTINGS), 'month');
			const s = HISTORY_SETTINGS[resolution];
			const target = '/api/v1/products/history?ids=' + ids + '&resolution=' + resolution + '&series=' + s.series + '&count=' + s.count;
			return sendJson(res, 200, await gameGet(target, 10000));
		}
		case '/api/sources': {
			requireRoute('sources');
			const ids = parseIds(q.get('ids'));
			if (!ids) {
				throw new HttpError(400, 'ids is required');
			}
			const period = oneOf(q.get('period'), ['thisMonth', 'lastMonth', 'thisYear', 'lastYear', 'lifetime'], 'lastMonth');
			return sendJson(res, 200, await gameGet('/api/v1/products/sources?ids=' + ids + '&period=' + period, 10000));
		}
		case '/api/screenshot': {
			if (!cfg.screenshot) {
				throw new HttpError(404, 'Screenshots sind deaktiviert.');
			}
			requireRoute('screenshot');
			const [w, h] = cfg.screenshotSize.split('x').map(Number);
			const img = await gameGet('/screenshot?width=' + w + '&height=' + h, 5000, true);
			res.writeHead(200, { 'Content-Type': img.type, 'Cache-Control': 'no-store' });
			return res.end(img.buf);
		}
		default:
			throw new HttpError(404, 'Unknown route');
	}
}

function serveStatic(url, res) {
	const name = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
	const file = path.normalize(path.join(publicDir, name));
	if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
		throw new HttpError(404, 'Not found');
	}
	const type = MIME[path.extname(file)] || 'application/octet-stream';
	const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' };
	if (type.includes('charset') && acceptsGzip(res)) {
		res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
		return fs.createReadStream(file).pipe(zlib.createGzip()).pipe(res);
	}
	res.writeHead(200, headers);
	fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'");
	try {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			throw new HttpError(405, 'Read-only: nur GET erlaubt.');
		}
		const url = new URL(req.url, 'http://localhost');
		if (url.pathname.startsWith('/api/')) {
			await handleApi(url, req, res);
		} else {
			serveStatic(url, res);
		}
	} catch (e) {
		const status = e.status && e instanceof HttpError ? e.status : e.status === 404 ? 404 : 502;
		if (!(e instanceof HttpError)) {
			console.warn('[request]', req.url, e.message);
		}
		if (!res.headersSent) {
			sendJson(res, status, { error: e instanceof HttpError || status === 404 ? e.message : 'Spiel nicht erreichbar.' });
		} else {
			res.end();
		}
	}
});

// ---------------------------------------------------------------------------------------------------------------
// Tailscale Funnel, owned by this process so it can never outlive the server.
//
// The funnel runs in the foreground mode of the tailscale CLI as a child of this process. Tailscale keeps such a
// share only while that CLI process lives, nothing is stored. The child ends when this process ends, however that
// happens: Ctrl+C, a closed console window, a crash, or a hard kill (on Windows node puts its children in a job
// that the system closes together with node). A reboot ends it as well. The --bg mode is not used, because it
// stores the funnel in Tailscale until someone turns it off.

const { spawn, spawnSync } = require('child_process');
let funnelChild = null;

function tailscaleExe() {
	const inProgramFiles = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
	return fs.existsSync(inProgramFiles) ? inProgramFiles : 'tailscale';
}

const FUNNEL_RETRY_MS = 30000;
let funnelRetry = null;
let funnelWaitingSaid = false;
let shuttingDown = false;

// Running, or Stopped/NeedsLogin/… when Tailscale is disconnected. Null when the CLI could not tell.
function tailscaleState(exe) {
	const r = spawnSync(exe, ['status', '--json'], { windowsHide: true, timeout: 10000, encoding: 'utf8' });
	try {
		return JSON.parse(r.stdout).BackendState || null;
	} catch (e) {
		return null;
	}
}

function retryFunnel() {
	if (shuttingDown || funnelRetry) return;
	funnelRetry = setTimeout(() => {
		funnelRetry = null;
		startFunnel();
	}, FUNNEL_RETRY_MS);
	funnelRetry.unref();
}

// Starts the funnel and keeps it up: when Tailscale is disconnected or the funnel ends, it tries again every
// 30 seconds, so connecting Tailscale later is enough.
function startFunnel() {
	if (cfg.funnel !== 'on' && cfg.funnel !== 'serve') {
		return;
	}
	const exe = tailscaleExe();
	const mode = cfg.funnel === 'on' ? 'funnel' : 'serve';
	const backend = tailscaleState(exe);
	if (backend && backend !== 'Running') {
		if (!funnelWaitingSaid) {
			console.warn('[funnel] Tailscale ist nicht verbunden (' + backend + '). Bitte Tailscale verbinden, der Funnel startet dann von selbst.');
			funnelWaitingSaid = true;
		}
		return retryFunnel();
	}
	funnelWaitingSaid = false;
	// Removes a share that an earlier version of the start script stored with --bg. It would stay on otherwise.
	spawnSync(exe, [mode, '--https=' + cfg.funnelHttps, 'off'], { windowsHide: true, timeout: 10000 });

	const child = spawn(exe, [mode, '--https=' + cfg.funnelHttps, 'http://127.0.0.1:' + cfg.port], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
	funnelChild = child;
	const print = (data) => {
		for (const line of String(data).split(/\r?\n/)) {
			if (line.trim() && !line.includes('Ctrl+C')) {
				console.log('[funnel] ' + line);
			}
		}
	};
	child.stdout.on('data', print);
	child.stderr.on('data', print);
	child.on('error', (e) => {
		funnelChild = null;
		console.warn('[funnel] Tailscale konnte nicht gestartet werden (' + e.message + '). Das Dashboard läuft nur lokal.');
	});
	child.on('exit', (code) => {
		if (funnelChild === child) {
			funnelChild = null;
			console.warn('[funnel] Der Funnel wurde beendet (Code ' + code + '). Das Dashboard ist nicht mehr von außen erreichbar. Neuer Versuch in 30 Sekunden.');
			retryFunnel();
		}
	});
}

function stopFunnel() {
	shuttingDown = true;
	clearTimeout(funnelRetry);
	if (funnelChild) {
		const child = funnelChild;
		funnelChild = null;
		child.kill();
		console.log('[funnel] Der Funnel ist aus.');
	}
}

process.on('exit', stopFunnel);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
	process.on(signal, () => {
		stopFunnel();
		process.exit(0);
	});
}
process.on('uncaughtException', (e) => {
	console.error(e);
	stopFunnel();
	process.exit(1);
});

server.on('error', (e) => {
	console.error('Der Server konnte nicht starten: ' + e.message);
	process.exit(1);
});

server.listen(cfg.port, cfg.host, () => {
	console.log('Spectator dashboard: http://localhost:' + cfg.port + '/  (game: ' + cfg.game + ')');
	poll();
	setTimeout(watch, cfg.watchMs);
	setTimeout(checkAnomalies, 3000);
	startFunnel();   // only once the port is ours, never in front of another program
});
