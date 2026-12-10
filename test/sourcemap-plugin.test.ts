import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import { nightpostSourcemapPlugin } from '../src/sourcemap-plugin.ts';

/**
 * The Vite plugin guards (R2-5).
 *
 * Same wire vector as the monitor and @nightpost/js:
 * `nightpost/testdata/wire/11-sourcemap-upload.json`.
 */
const VECTOR_MAP = {
	version: 3,
	file: 'app.js',
	sources: ['src/app.ts'],
	names: [],
	mappings: 'AAAA'
};

interface Captured {
	url: string;
	headers: IncomingMessage['headers'];
	envelope: { release?: string; filename?: string; map?: unknown };
}

interface Harness {
	endpoint: string;
	captured: Captured[];
	close: () => Promise<void>;
}

async function harness(): Promise<Harness> {
	const captured: Captured[] = [];
	const server: Server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk));
		req.on('end', () => {
			let envelope: Captured['envelope'] = {};
			try {
				const raw = Buffer.concat(chunks);
				const decoded =
					req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
				envelope = JSON.parse(decoded.toString('utf8'));
			} catch {
				envelope = {};
			}
			captured.push({ url: req.url ?? '', headers: req.headers, envelope });
			res.writeHead(202);
			res.end('accepted');
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		captured,
		close: () => new Promise<void>((resolve) => server.close(() => resolve()))
	};
}

/** A build output directory with the chunks a bundle emits. */
async function outDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'nightpost-vite-'));
	await mkdir(join(dir, 'assets'), { recursive: true });
	await writeFile(join(dir, 'assets/app.js.map'), JSON.stringify(VECTOR_MAP), 'utf8');
	return dir;
}

test('closeBundle uploads the emitted maps with release and urlPrefix', async () => {
	const h = await harness();
	try {
		const dir = await outDir();
		const plugin = nightpostSourcemapPlugin({
			endpoint: h.endpoint,
			project: 'demo',
			key: 's3cret',
			release: 'v1.2.3',
			urlPrefix: '/static'
		});
		plugin.configResolved({ build: { outDir: dir } });
		await plugin.closeBundle();

		assert.equal(plugin.name, 'nightpost-sourcemaps');
		assert.equal(plugin.apply, 'build');
		assert.equal(h.captured.length, 1);
		const request = h.captured[0];
		assert.equal(request.url, '/ingest/demo/sourcemaps');
		assert.equal(request.headers['x-monitor-key'], 's3cret');
		assert.equal(request.headers['content-encoding'], 'gzip');
		assert.deepEqual(request.envelope, {
			release: 'v1.2.3',
			filename: 'static/assets/app.js',
			map: VECTOR_MAP
		});
	} finally {
		await h.close();
	}
});

test('a disabled plugin makes no request', async () => {
	const h = await harness();
	try {
		const dir = await outDir();
		const plugin = nightpostSourcemapPlugin({
			enabled: false,
			endpoint: h.endpoint,
			project: 'demo',
			key: 's3cret',
			release: 'v1.2.3'
		});
		plugin.configResolved({ build: { outDir: dir } });
		await plugin.closeBundle();
		assert.equal(h.captured.length, 0);
	} finally {
		await h.close();
	}
});

test('a missing key is a clean no-op, not a failed build', async () => {
	const h = await harness();
	const warnings: string[] = [];
	const original = console.warn;
	console.warn = (message: string) => warnings.push(message);
	try {
		const dir = await outDir();
		const plugin = nightpostSourcemapPlugin({
			endpoint: h.endpoint,
			project: 'demo',
			release: 'v1.2.3'
		});
		plugin.configResolved({ build: { outDir: dir } });
		await plugin.closeBundle();
		assert.equal(h.captured.length, 0);
		assert.ok(
			warnings.some((line) => line.includes('key')),
			`a warning naming the missing key was expected, got ${warnings.join(' | ')}`
		);
	} finally {
		console.warn = original;
		await h.close();
	}
});

test('a broken upload never throws out of closeBundle', async () => {
	const h = await harness();
	try {
		// A missing output directory makes uploadSourceMaps itself throw, so
		// this is the case the plugin's own catch exists for: a build must
		// never fail because telemetry could not be uploaded.
		const plugin = nightpostSourcemapPlugin({
			endpoint: h.endpoint,
			project: 'demo',
			key: 's3cret',
			release: 'v1.2.3'
		});
		plugin.configResolved({ build: { outDir: join(tmpdir(), 'nightpost-does-not-exist-9f3') } });
		await plugin.closeBundle();
		assert.equal(h.captured.length, 0);
	} finally {
		await h.close();
	}
});
