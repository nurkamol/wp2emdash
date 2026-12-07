import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The newest compatibility date every installed Workers runtime (workerd) accepts. A workerd release
 * 1.YYYYMMDD.n supports dates up to YYYY-MM-DD. The stack is pinned (STACK), so "a week back from today"
 * outruns it after a fortnight and the dev server refuses to start ("This Worker requires compatibility date …,
 * but the newest date supported by this server binary is …"). Several workerd copies can be installed (Wrangler's
 * and the Vite plugin's miniflare): the oldest one decides. undefined when none is found.
 */
export function newestRuntimeDate(dirNames: string[]): string | undefined {
	const dates = dirNames.flatMap((n) => {
		const m = /^workerd@1\.(\d{4})(\d{2})(\d{2})\./.exec(n);
		return m ? [`${m[1]}-${m[2]}-${m[3]}`] : [];
	});
	return dates.sort()[0];
}

/** wrangler.jsonc text with its compatibility_date lowered to `max` when it is newer; unchanged otherwise. */
export function clampCompatibilityDate(wrangler: string, max: string): { text: string; from?: string } {
	const m = /("compatibility_date":\s*")(\d{4}-\d{2}-\d{2})(")/.exec(wrangler);
	const date = m?.[2];
	if (!m || !date || date <= max) return { text: wrangler };
	return { text: wrangler.replace(m[0], `${m[1]}${max}${m[3]}`), from: date };
}

/** After install: cap the project's compatibility date at what its installed runtimes support. Returns the change, if any. */
export function capProjectCompatibilityDate(project: string): { from: string; to: string } | undefined {
	const pnpmDir = join(project, "node_modules", ".pnpm");
	const file = join(project, "wrangler.jsonc");
	if (!existsSync(pnpmDir) || !existsSync(file)) return undefined;
	const max = newestRuntimeDate(readdirSync(pnpmDir));
	if (!max) return undefined;
	const r = clampCompatibilityDate(readFileSync(file, "utf8"), max);
	if (!r.from) return undefined;
	writeFileSync(file, r.text);
	return { from: r.from, to: max };
}
