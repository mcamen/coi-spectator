// Copyright (c) 2026 Marcus Camen <mcamen@mcamen.de>
'use strict';
// Saves one screenshot per in-game month, so viewers can watch the island grow. The picture is whatever the game
// camera shows at that moment, the game has no fixed view to capture.
// Frames live in data/timelapse/<gameId>/<year>-<month>.jpg and survive restarts of the dashboard.

const fs = require('fs');
const path = require('path');

const FRAME_RE = /^\d{1,7}-\d{2}\.jpg$/;
const GAME_RE = /^[A-Za-z0-9_-]{1,40}$/;

class Timelapse {
	constructor({ dir, capture, maxFrames }) {
		this.dir = dir;
		this.capture = capture;        // async () => Buffer of a JPG
		this.maxFrames = maxFrames;
		this.busy = false;
		this.lastKey = null;
	}

	gameDir(gameId) {
		if (!GAME_RE.test(String(gameId))) return null;
		return path.join(this.dir, String(gameId));
	}

	// Called on every poll. Takes a frame when a new month began, and once for the month the dashboard started in.
	async onPoll(info) {
		if (this.busy || !info || info.isPaused) return;
		const dir = this.gameDir(info.gameId);
		if (!dir) return;
		const [year, month] = String(info.date).split('-');
		const name = year + '-' + String(month).padStart(2, '0') + '.jpg';
		const key = info.gameId + '/' + name;
		if (key === this.lastKey) return;
		this.lastKey = key;
		const file = path.join(dir, name);
		if (fs.existsSync(file)) return;
		this.busy = true;
		try {
			const jpg = await this.capture();
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(file, jpg);
			this.prune(dir);
		} catch (e) {
			this.lastKey = null;   // try again on the next poll
			console.warn('[timelapse]', e.message);
		} finally {
			this.busy = false;
		}
	}

	prune(dir) {
		const frames = this.frameNames(dir);
		for (const name of frames.slice(0, Math.max(0, frames.length - this.maxFrames))) {
			fs.unlinkSync(path.join(dir, name));
		}
	}

	frameNames(dir) {
		if (!dir || !fs.existsSync(dir)) return [];
		const order = (name) => name.replace('.jpg', '').split('-').map(Number);
		return fs.readdirSync(dir).filter((n) => FRAME_RE.test(n)).sort((a, b) => {
			const [ya, ma] = order(a), [yb, mb] = order(b);
			return ya - yb || ma - mb;
		});
	}

	list(gameId) {
		return this.frameNames(this.gameDir(gameId)).map((name) => {
			const [year, month] = name.replace('.jpg', '').split('-');
			return { name, year: Number(year), month: Number(month) };
		});
	}

	file(gameId, name) {
		const dir = this.gameDir(gameId);
		if (!dir || !FRAME_RE.test(name)) return null;
		const file = path.join(dir, name);
		return fs.existsSync(file) ? file : null;
	}
}

module.exports = { Timelapse };
