'use strict';
// Read-only spectator proxy for the Captain of Industry web API.
// Viewers never talk to the game: they only reach this server, which polls the game itself, caches the answers
// and offers a fixed, sanitized set of GET routes. The game's /command route is never forwarded.

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const cfg = {
	game: (process.env.GAME_URL || 'http://127.0.0.1:3073').replace(/\/+$/, ''),
	port: Number(process.env.PORT || 8080),
	host: process.env.HOST || '0.0.0.0',
	pollMs: Number(process.env.POLL_MS || 2000),
	title: process.env.TITLE || 'Mesonix',
	screenshot: (process.env.SCREENSHOT || 'on') !== 'off',
	screenshotSize: process.env.SCREENSHOT_SIZE || '960x540',
	trustProxy: process.env.TRUST_PROXY === '1',
	maxStreams: Number(process.env.MAX_STREAMS || 500),
	ratePerMinute: Number(process.env.RATE_PER_MINUTE || 120),
	// off, on (public on the internet) or serve (only inside the own tailnet). See startFunnel.
	funnel: (process.env.FUNNEL || 'off').toLowerCase(),
	funnelHttps: Number(process.env.FUNNEL_HTTPS || 443),
};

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

let state = { online: false, info: null, pinned: [], stats: {}, error: 'Noch keine Verbindung zum Spiel.' };
let statePayload = '';
let lastSessionId = null;
const streams = new Set();

async function poll() {
	try {
		const info = await gameGet('/api/v1/game-info', 0);
		if (lastSessionId !== null && info.sessionId !== lastSessionId) {
			cache.clear();
			icons.clear();
			knownIds = null;
		}
		lastSessionId = info.sessionId;
		const [pinned, stats] = await Promise.all([
			gameGet('/api/v1/products?pinned=true', 10000),
			gameGet('/api/v1/products/stats?pinned=true', 0),
		]);
		state = { online: true, info, pinned: pinned.products, stats: stats.products, error: '' };
	} catch (e) {
		state = { ...state, online: false, error: 'Das Spiel ist nicht erreichbar.' };
		console.warn('[poll]', e.message);
	}
	broadcast();
	setTimeout(poll, cfg.pollMs);
}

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
		streams.add(res);
		req.on('close', () => streams.delete(res));
		return;
	}
	if (route.startsWith('/api/icons/')) {
		return sendIcon(route.slice('/api/icons/'.length), res);
	}
	if (!allowed(req)) {
		throw new HttpError(429, 'Zu viele Anfragen.');
	}

	switch (route) {
		case '/api/config':
			return sendJson(res, 200, { title: cfg.title, screenshot: cfg.screenshot, pollMs: cfg.pollMs });
		case '/api/state':
			return sendJson(res, 200, state);
		case '/api/products':
			return sendJson(res, 200, await gameGet('/api/v1/products', 30000));
		case '/api/stats': {
			const ids = parseIds(q.get('ids'));
			return sendJson(res, 200, await gameGet('/api/v1/products/stats' + (ids ? '?ids=' + ids : ''), 4000));
		}
		case '/api/history': {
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

function startFunnel() {
	if (cfg.funnel !== 'on' && cfg.funnel !== 'serve') {
		return;
	}
	const exe = tailscaleExe();
	const mode = cfg.funnel === 'on' ? 'funnel' : 'serve';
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
			console.warn('[funnel] Der Funnel wurde beendet (Code ' + code + '). Das Dashboard ist nicht mehr von außen erreichbar.');
		}
	});
}

function stopFunnel() {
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
	startFunnel();   // only once the port is ours, never in front of another program
});
