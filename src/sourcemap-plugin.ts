/**
 * Nightpost source-map upload as a Vite plugin (R2-5).
 *
 * `closeBundle` runs once per production build, after the bundler has written
 * every chunk and its `.map`, so the upload sees the complete file set. `apply:
 * 'build'` keeps the plugin out of `vite dev` entirely.
 *
 * Two rules, both borrowed from @nightpost/js: a build never fails because an
 * upload failed, and a missing configuration is a clean no-op with one warning.
 *
 * Import it from the `@nightpost/sveltekit/vite` subpath, not the package root:
 * the root loads `$env/dynamic/private` and cannot be evaluated in vite.config.
 */

import { uploadSourceMaps } from '@nightpost/js/sourcemaps';

/** Configuration for {@link nightpostSourcemapPlugin}. */
export interface NightpostSourcemapPluginOptions {
	/** Monitor origin, e.g. `https://monitor.example`. Falls back to `NIGHTPOST_URL`. */
	endpoint?: string;
	/** Project key. Falls back to `NIGHTPOST_PROJECT`. */
	project?: string;
	/** Project ingest key. Falls back to `NIGHTPOST_KEY`. */
	key?: string;
	/** Release id; it must equal the `release` the app reports. Falls back to `NIGHTPOST_RELEASE`. */
	release?: string;
	/** Prefix prepended to every filename, e.g. `/static`. */
	urlPrefix?: string;
	/** Delete each `.map` after its own 2xx upload. */
	deleteAfterUpload?: boolean;
	/** `false` disables the plugin outright. Default: enabled. */
	enabled?: boolean;
}

/** The slice of a resolved Vite config this plugin needs. */
export interface ResolvedConfigLike {
	build: { outDir: string };
}

/** The plugin object, typed structurally so no `vite` dependency is required. */
export interface NightpostVitePlugin {
	name: string;
	apply: 'build';
	configResolved(config: ResolvedConfigLike): void;
	closeBundle(): Promise<void>;
}

/** Which configuration values are still empty, as the words the warning uses. */
function missingOptions(values: {
	endpoint: string;
	project: string;
	key: string;
	release: string;
}): string[] {
	const missing: string[] = [];
	if (!values.endpoint) missing.push('endpoint');
	if (!values.project) missing.push('project');
	if (!values.key) missing.push('key');
	if (!values.release) missing.push('release');
	return missing;
}

/**
 * Upload the production build's source maps to Nightpost.
 *
 * ```ts
 * // vite.config.ts
 * import { nightpostSourcemapPlugin } from '@nightpost/sveltekit/vite';
 * export default { plugins: [nightpostSourcemapPlugin({ release: process.env.GIT_SHA })] };
 * ```
 */
export function nightpostSourcemapPlugin(
	options: NightpostSourcemapPluginOptions = {}
): NightpostVitePlugin {
	let outDir = '';
	return {
		name: 'nightpost-sourcemaps',
		apply: 'build',
		configResolved(config) {
			outDir = config.build?.outDir ?? '';
		},
		async closeBundle() {
			if (options.enabled === false) {
				return;
			}
			const values = {
				endpoint: (options.endpoint ?? process.env.NIGHTPOST_URL ?? '').trim(),
				project: (options.project ?? process.env.NIGHTPOST_PROJECT ?? '').trim(),
				key: (options.key ?? process.env.NIGHTPOST_KEY ?? '').trim(),
				release: (options.release ?? process.env.NIGHTPOST_RELEASE ?? '').trim()
			};
			const missing = missingOptions(values);
			if (missing.length > 0) {
				// A local build with no monitor configured is normal, so this is a
				// warning and never a failure.
				console.warn(`[nightpost] source map upload skipped: ${missing.join(', ')} not set`);
				return;
			}
			if (!outDir) {
				console.warn('[nightpost] source map upload skipped: the build output directory is unknown');
				return;
			}
			try {
				const result = await uploadSourceMaps({
					endpoint: values.endpoint,
					project: values.project,
					key: values.key,
					release: values.release,
					dir: outDir,
					urlPrefix: options.urlPrefix,
					deleteAfterUpload: options.deleteAfterUpload
				});
				if (result.uploaded.length > 0) {
					console.info(
						`[nightpost] uploaded ${result.uploaded.length} source map(s) for ${values.release}`
					);
				}
				for (const file of result.failed) {
					console.warn(`[nightpost] source map ${file.filename} was not uploaded: ${file.error}`);
				}
			} catch (err) {
				// Never break a build for telemetry.
				console.warn(`[nightpost] source map upload failed: ${(err as Error).message}`);
			}
		}
	};
}
