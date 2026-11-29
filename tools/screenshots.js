// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Takes the screenshots for the README from a running dashboard, with headless Chrome or Edge driven through the
// DevTools protocol (Node's built-in WebSocket, no packages needed).
//
//   node tools/screenshots.js [dashboard url] [output folder] [only these files …]
//   node tools/screenshots.js http://127.0.0.1:8080 docs/screenshots
//   MOCK_URL=http://127.0.0.1:8082 node tools/screenshots.js http://127.0.0.1:8080 docs/screenshots
//
// The dashboard needs live data, so the game should be running. Findings appear only after about a minute of
// server uptime, so start the server a minute before.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = (process.argv[2] || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const outDir = path.resolve(process.argv[3] || path.join(__dirname, '..', 'docs', 'screenshots'));
const PORT = 9333;

// element: clip the picture to this element (with a margin). base: another dashboard, e.g. one on the mock game.
const SHOTS = [
	{ file: 'overview.png', path: '/', width: 1280, height: 900, wait: 6000, fullPage: true, maxHeight: 2600 },
	{ file: 'trends.png', path: '/#trends', width: 1280, height: 1150, wait: 6000 },
	{ file: 'detail.png', path: '/', width: 1280, height: 1000, wait: 5000,
		run: "openDetail('Product_Steel', 'Stahl'); await new Promise((r) => setTimeout(r, 2500)); document.querySelector('.chain').scrollIntoView({ block: 'center' });" },
	{ file: 'milestones.png', path: '/#milestones', width: 1280, height: 1000, wait: 6000 },
	{ file: 'timelapse.png', path: '/#timelapse', width: 1280, height: 860, wait: 6000 },
	{ file: 'mobile.png', path: '/', width: 390, height: 844, wait: 6000, scale: 2 },
	{ file: 'overlay.png', path: '/overlay.html', width: 420, height: 280, wait: 6000, transparent: true },
];

// Findings need a game with a problem. With MOCK_URL set (a dashboard on tools/mock-game.js with its incident)
// these come from there, otherwise from the main dashboard.
const MOCK_SHOTS = [
	{ file: 'anomalies.png', path: '/', width: 1280, height: 1400, wait: 6000, element: '#anomalies' },
	{ file: 'overlay-anomalies.png', path: '/overlay.html', width: 420, height: 280, wait: 6000, transparent: true },
];

function browserPath() {
	const candidates = [
		process.env.CHROME,
		'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
		'/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	].filter(Boolean);
	const found = candidates.find((p) => fs.existsSync(p));
	if (!found) throw new Error('Chrome or Edge not found, set CHROME to its path.');
	return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
	for (let i = 0; i < 50; i++) {
		try {
			const r = await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' });
			if (r.ok) return (await r.json()).webSocketDebuggerUrl;
		} catch (e) { /* not up yet */ }
		await sleep(200);
	}
	throw new Error('The browser did not start.');
}

function session(wsUrl) {
	const ws = new WebSocket(wsUrl);
	let id = 0;
	const waiting = new Map();
	ws.onmessage = (event) => {
		const msg = JSON.parse(event.data);
		if (msg.id && waiting.has(msg.id)) {
			const { resolve, reject } = waiting.get(msg.id);
			waiting.delete(msg.id);
			msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
		}
	};
	const send = (method, params = {}) => new Promise((resolve, reject) => {
		const n = ++id;
		waiting.set(n, { resolve, reject });
		ws.send(JSON.stringify({ id: n, method, params }));
	});
	return new Promise((resolve) => { ws.onopen = () => resolve({ send, close: () => ws.close() }); });
}

async function shoot(cdp, shot) {
	const scale = shot.scale || 1;
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: shot.width, height: shot.height, deviceScaleFactor: scale, mobile: shot.width < 600 });
	await cdp.send('Emulation.setDefaultBackgroundColorOverride', shot.transparent ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {});
	// A fresh page each time: a change of only the #part would keep the old page with its open dialog.
	await cdp.send('Page.navigate', { url: 'about:blank' });
	await sleep(300);
	await cdp.send('Page.navigate', { url: (shot.base || base) + shot.path });
	await sleep(shot.wait);
	if (shot.run) await cdp.send('Runtime.evaluate', { expression: '(async () => { ' + shot.run + ' })()', awaitPromise: true });
	await sleep(800);
	let height = shot.height;
	let clip = null;
	if (shot.element) {
		const { result } = await cdp.send('Runtime.evaluate', {
			expression: "JSON.stringify((() => { const r = document.querySelector('" + shot.element + "').closest('.panel').getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, width: r.width, height: r.height }; })())",
		});
		const r = JSON.parse(result.value);
		const m = 12;
		clip = { x: Math.max(0, r.x - m), y: Math.max(0, r.y - m), width: r.width + 2 * m, height: r.height + 2 * m, scale: 1 };
	}
	if (shot.fullPage) {
		const metrics = await cdp.send('Page.getLayoutMetrics');
		height = Math.min(Math.ceil(metrics.cssContentSize.height), shot.maxHeight || 4000);
		await cdp.send('Emulation.setDeviceMetricsOverride', { width: shot.width, height, deviceScaleFactor: scale, mobile: false });
		await sleep(800);
	}
	const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: Boolean(clip), clip: clip || { x: 0, y: 0, width: shot.width, height, scale: 1 } });
	fs.writeFileSync(path.join(outDir, shot.file), Buffer.from(data, 'base64'));
	console.log('saved', shot.file, shot.width + 'x' + height);
}

(async () => {
	fs.mkdirSync(outDir, { recursive: true });
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'coi-shots-'));
	const browser = spawn(browserPath(), ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
		'--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
	try {
		const cdp = await session(await connect());
		await cdp.send('Page.enable');
		const only = process.argv.slice(4);
		const mock = process.env.MOCK_URL;
		const all = [...SHOTS, ...MOCK_SHOTS.map((s) => (mock ? { ...s, base: mock.replace(/\/+$/, '') } : s))];
		for (const shot of all) if (only.length === 0 || only.includes(shot.file)) await shoot(cdp, shot);
		cdp.close();
	} finally {
		browser.kill();
		await sleep(500);
		fs.rmSync(profile, { recursive: true, force: true });
	}
})().catch((e) => {
	console.error(e.message);
	process.exitCode = 1;
});
