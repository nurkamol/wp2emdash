/**
 * Phase 4 — scaffold. Generates sites/<slug>/project/: the starter + per-site tokens, motion,
 * header config, forms, seed (section library, collections, menus, and the migrated content for
 * local preview). Installs, builds, measures the Worker bundle. Never deploys: staging deploy is
 * an owner-approved step (load, M6).
 */
import { spawn } from "node:child_process";
import { footerCredit } from "../scaffold/credit.js";
import { capProjectCompatibilityDate } from "../scaffold/compat-date.js";
import { businessFooter } from "../scaffold/business.js";
import { createHash, randomBytes } from "node:crypto";
import type { OgCardOptions } from "../../packages/og/src/index.js";
import { OG_DEPENDENCIES, ogColors, ogFonts } from "../scaffold/og.js";
import { backupsOptions, RESTORE_DRILL_BINDING } from "../scaffold/backups.js";
import { healthOptions, mailBaselineFrom, oldUrlMap } from "../scaffold/health.js";
import { ardManifest } from "../../starter/src/utils/ard.js";
import { CSP_REPORT_PATH } from "../../starter/src/utils/csp-report.js";
import { mediaOptions, workerNeedsAi } from "../scaffold/media.js";
import { changeRequestsOptions } from "../scaffold/change-requests.js";
import { consentScaffold } from "../scaffold/consent.js";
import { motionOptions } from "../scaffold/motion.js";
import { analyticsOptions, carriedAnalytics, describeCarried, detectFromSnapshot, hasCarried, lookupRumSite } from "../scaffold/analytics.js";
import { credentialsFor } from "../commands/provision.js";
import { carriedWidgets } from "../scaffold/widgets.js";
import { loadSiteEnv } from "../extract/credentials.js";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { MenuCapture } from "../audit/interactions.js";
import type { BricksHeaderLook, BricksLayout } from "../adapters/bricks/layout.js";
import type { KitConfig } from "../config/schema.js";
import { siteEnvironments } from "../core/environments.js";
import { KIT_ROOT } from "../core/paths.js";
import { writeBuildMarker } from "../core/build-marker.js";
import type { GateCheck } from "../core/state.js";
import type { IrPage, IrSite } from "../ir/schema.js";
import { missingFamilies, resolveGoogleHref, selfHostGoogleFonts, typekitKit } from "../scaffold/fonts.js";
import { clientRepoFiles, deployScripts, deployChainScript, deployEnvScript, deployProductionScript, versionsDeployScript, writeClientRepo } from "../scaffold/client-repo.js";
import { loadOverrides } from "../config/overrides.js";
import { pluginForm } from "../../packages/forms/src/index.js";
import { applySensitivePolicy, applyUploadPolicy, fluentFormToDefinition, type FormDefinitionOut } from "../scaffold/forms.js";
import { applyStackBreakpoint, buildMotion, buildSiteConfig, buildTokens, type DesignCapture, fluid, type HeaderCapture, headerTokens, panelExtras, stackBreakpoint } from "../scaffold/generate.js";
import { buildSeed, type MediaInfo, seedMediaResolver } from "../scaffold/seed.js";
import { astroSessions, sessionsBucketBinding, sessionStore } from "../scaffold/sessions.js";
import { lintInlineScripts } from "../scaffold/csp-lint.js";
import { withDeployCheck } from "../scaffold/deploy-check.js";
import { astroPerf, brandHashes, hashStaticAssets, imageHosts, type PerfConfig, perfSite, rewarmSiteConfig, withWarmup, wranglerPerf, writePerfFiles } from "../scaffold/perf.js";
import { blockTypesFor, SHOP_BLOCK_TYPES } from "../starter/library.js";
import { customStylesheet } from "../transform/custom-css.js";
import type { WpUrlRules } from "../transform/wp-urls.js";
import type { SiteFeatures } from "../transform/site-features.js";
import { starterWidgetAreas, type WidgetPlan } from "../transform/widgets.js";
import type { SectionsPlan } from "../transform/sections.js";
import { type BlogPlan, starterBlogConfig } from "../transform/blog.js";
import { type CptPlan, starterCollectionsConfig } from "../transform/cpt.js";
import { type CommentsPlan, starterCommentsConfig } from "../transform/comments.js";
import type { MediaEntry } from "./extract.js";
import type { PhaseContext } from "./index.js";

/**
 * Worker vars for the form outbox (kit.config forms.outbox), the same in both environments — staging adds its own hold
 * when it has no test inbox. keepSent → FORM_OUTBOX_KEEP_SENT="1": every message is kept, also once emailed.
 */
export function outboxVars(outbox: { days: number; hold: boolean; keepSent?: boolean } | undefined): Record<string, string> {
	if (!outbox) return {};
	return { FORM_OUTBOX_DAYS: String(outbox.days), ...(outbox.hold ? { FORM_OUTBOX_HOLD: "1" } : {}), ...(outbox.keepSent ? { FORM_OUTBOX_KEEP_SENT: "1" } : {}) };
}

/**
 * Workers placement (kit.config performance.smartPlacement / placementRegion; docs/spikes/performance-findings.md).
 * Wrangler 4.163.0 accepts `{ "mode": "smart" }` or one hint (`{ "region": "aws:us-east-1" }`), not both.
 */
export function placementJson(perf: Pick<PerfConfig, "smartPlacement" | "placementRegion"> | undefined, d1Location?: string): string {
	if (typeof perf?.placementRegion === "string") return `\n\t// Placement Hint (performance.placementRegion): uncached renders run next to the database's region.\n\t"placement": ${JSON.stringify({ region: perf.placementRegion })},`;
	if (perf?.smartPlacement) return `\n\t// Smart Placement (performance.smartPlacement): Cloudflare may run the Worker nearer its database.\n\t"placement": { "mode": "smart" },`;
	const auto = perf?.placementRegion === false ? undefined : placementFor(d1Location);
	return auto ? `\n\t// Placement Hint, from the database's location (${d1Location}): uncached renders run next to it. performance.placementRegion: false turns it off.\n\t"placement": ${JSON.stringify({ region: auto })},` : "";
}

/**
 * D1 location hint (recorded by provision) → the nearest cloud region a Placement Hint accepts. Unknown → no hint.
 * Within a continent the choice costs a few milliseconds; across an ocean it is the difference measured above.
 */
export function placementFor(d1Location: string | undefined): string | undefined {
	const map: Record<string, string> = { enam: "aws:us-east-1", wnam: "aws:us-west-1", weur: "aws:eu-central-1", eeur: "aws:eu-central-1", apac: "aws:ap-southeast-1", oc: "aws:ap-southeast-2" };
	return d1Location ? map[d1Location.toLowerCase()] : undefined;
}

/** Versions verified together in docs/spikes (M0 + M5). Upgrades are deliberate: bump here, rerun verify. */
export const STACK = {
	node: ">=24",
	astro: "7.4.12",
	emdash: "1.6.0",
	"@emdash-cms/cloudflare": "1.6.0",
	"@astrojs/cloudflare": "14.4.8",
	"@astrojs/react": "7.1.9",
	react: "19.2.4",
	"react-dom": "19.2.4",
	wrangler: "4.163.0",
	/** Pinned in starter/pnpm-workspace.yaml `overrides` (the adapter's caret range would pick up a plugin needing a newer Wrangler). */
	"@cloudflare/vite-plugin": "1.70.0",
	"@cloudflare/workers-types": "5.20261116.1",
	"@astrojs/check": "0.9.12",
	/** astro check (via @astrojs/check) supports TypeScript 5–6 only; without a pin the newest (7) is picked up. */
	typescript: "6.0.3",
	pnpm: "11.18.0",
} as const;

export interface CloudflareResources {
	staging?: { d1?: { name: string; id: string; fingerprint?: string }; r2?: { bucket: string }; worker?: { url?: string }; outbox?: { id: string }; session?: { id: string }; sessions?: { bucket: string } };
	production?: { d1?: { name: string; id: string; fingerprint?: string; location?: string }; r2?: { bucket: string }; worker?: { url?: string }; live?: boolean; outbox?: { id: string }; session?: { id: string }; sessions?: { bucket: string }; restoreDrill?: { name: string; id: string } };
}

/**
 * KV bindings of one environment in wrangler.jsonc: the form outbox (sites that keep one) and SESSION (Astro sessions)
 * once provision recorded its namespace. An explicit SESSION binding keeps the Cloudflare adapter from adding a bare one
 * that Wrangler auto-provisions on the first deploy (docs/spikes/M8-findings.md). Sessions on R2 (sessionKv false): no
 * SESSION binding — the namespace itself stays (recorded in cloudflare.json) for a switch back to KV.
 */
export function kvBindings(cf: CloudflareResources, e: "staging" | "production", outbox: boolean, sessionKv = true): { binding: string; id: string }[] {
	return [...(outbox && cf[e]?.outbox?.id ? [{ binding: "FORM_OUTBOX", id: cf[e]?.outbox?.id as string }] : []), ...(sessionKv && cf[e]?.session?.id ? [{ binding: "SESSION", id: cf[e]?.session?.id as string }] : [])];
}

const readJson = <T>(file: string): T | undefined => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : undefined);

const TURNSTILE_TEST = { TURNSTILE_SITE_KEY: "1x00000000000000000000AA", TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" };

/**
 * Worker vars per environment. Forms: provider and addresses are config (not secrets); the API key and Turnstile
 * secret are Wrangler secrets.
 * - production: FORM_TO = email.to. Single environment (no staging): also FORM_LIVE_HOST (the production host) and
 *   FORM_TEST_TO (email.stagingTo): a message sent from any other host — workers.dev before go-live, Workers preview
 *   URLs after it — is a test, emailed only to FORM_TEST_TO and never to FORM_TO (@wp2emdash/forms, outbox.ts →
 *   isTestRequest). Host-based, so nothing has to be flipped or redeployed at go-live.
 * - staging (opt-in): never emails the client — only email.stagingTo, else every message stays held in the outbox;
 *   Cloudflare's always-pass Turnstile test keys (developers.cloudflare.com/turnstile/troubleshooting/testing).
 */
export function workerVars(config: Pick<KitConfig, "email" | "forms"> & { sensitiveData?: boolean }, o: { staging: boolean; productionHost: string }): { production: Record<string, string>; staging: Record<string, string> } {
	// Chat notifications (@wp2emdash/forms chat.ts): FORM_CHAT="0" removes them; FORM_SENSITIVE="1" allows only
	// "notification only" (nothing a visitor wrote leaves the site). The channel secrets are Wrangler secrets.
	const chatVars: Record<string, string> = { ...(config.forms.chat === false ? { FORM_CHAT: "0" } : {}), ...(config.sensitiveData ? { FORM_SENSITIVE: "1" } : {}) };
	// CRM / mailing-list sync (@wp2emdash/forms crm.ts): FORM_CRM="0" removes it; pre-selected providers (and their list /
	// audience ids, not secrets) only on sites without sensitive data — there it is impossible whatever the config says.
	const crm = config.forms.crm;
	const crmVars: Record<string, string> =
		crm === false
			? { FORM_CRM: "0" }
			: !config.sensitiveData && crm?.providers.length
				? { FORM_CRM_PRESELECT: crm.providers.join(","), ...(crm.brevoListId ? { FORM_CRM_BREVO_LIST: String(crm.brevoListId) } : {}), ...(crm.mailchimpAudienceId ? { FORM_CRM_MAILCHIMP_AUDIENCE: crm.mailchimpAudienceId } : {}) }
				: {};
	// WebMCP form annotations (@wp2emdash/forms webmcp.ts): FORM_WEBMCP="0" removes them.
	const webmcpVars: Record<string, string> = config.forms.webmcp === false ? { FORM_WEBMCP: "0" } : {};
	const formVars: Record<string, string> = { ...outboxVars(config.forms.outbox), ...chatVars, ...crmVars, ...webmcpVars, ...(config.forms.uploads && config.forms.uploads.days !== 30 ? { FORM_UPLOAD_DAYS: String(config.forms.uploads.days) } : {}), EMAIL_PROVIDER: config.email.provider, ...(config.email.from ? { FORM_FROM: config.email.from } : {}), ...(config.email.to.length ? { FORM_TO: config.email.to.join(",") } : {}) };
	const single = o.staging ? {} : { FORM_LIVE_HOST: o.productionHost.replace(/^www\./, ""), ...(config.email.stagingTo.length ? { FORM_TEST_TO: config.email.stagingTo.join(",") } : {}) };
	const production = { ...formVars, ...single, ...(config.forms.turnstileSiteKey ? { TURNSTILE_SITE_KEY: config.forms.turnstileSiteKey } : {}) };
	const stagingMail = config.email.stagingTo.length ? { FORM_TO: config.email.stagingTo.join(",") } : { FORM_TO: "", ...(config.forms.outbox ? { FORM_OUTBOX_HOLD: "1" } : {}) };
	const { FORM_OUTBOX_HOLD: _prodHold, ...formVarsNoHold } = formVars;
	return { production, staging: { STAGING: "1", ...formVarsNoHold, ...stagingMail, ...TURNSTILE_TEST } };
}

/**
 * wrangler.jsonc. Top level = production. Single environment (default): no `env` block; `workers_dev` and
 * `preview_urls` on, so the Worker answers on workers.dev until go-live and every `wrangler versions upload` gets a
 * preview URL (docs/spikes/single-env-findings.md). Opt-in staging: `env.staging` with its own Worker, data and vars
 * (unchanged from before 2026-11-20).
 */
export function wranglerJsonc(o: { config: Pick<KitConfig, "email" | "forms"> & { sensitiveData?: boolean }; workerName: string; compatibilityDate: string; cf: CloudflareResources; staging: boolean; sandboxedEnvs: string[][]; seoPanel: boolean; health?: boolean; backups?: boolean; restoreDrill?: boolean; media?: boolean; ai?: boolean; productionHost: string; perf?: PerfConfig; live?: boolean; keepWorkersDev?: boolean; sessions?: "r2" | "kv" }): string {
	const { config, workerName, cf } = o;
	// SELF: the SEO dashboard and Site health request the site's own pages through the Worker itself; Backups restores
	// through EmDash's own API as the admin who confirmed; Media replaces and moves files the same way.
	const self = o.seoPanel || !!o.health || !!o.backups || !!o.media;
	// Workers AI (Media's alt text suggestions, kit.config media.aiAlt; SEO fix-it drafts): not inherited by named environments.
	const ai = o.ai ? `\n\t// Workers AI: Media's alt text suggestions (kit.config media.aiAlt) and SEO fix-it drafts (seo.panel, not on sensitive sites).\n\t"ai": { "binding": "AI" },` : "";
	const loader = (e: "staging" | "production") => o.sandboxedEnvs.some((envs) => envs.includes(e));
	const d1 = (env: "staging" | "production", fallback: string) => JSON.stringify({ binding: "DB", database_name: cf[env]?.d1?.name ?? fallback, ...(cf[env]?.d1?.id ? { database_id: cf[env]?.d1?.id } : {}) });
	// Backups' restore test (production only, never staging): an empty scratch database, bound only once provision
	// recorded its id — a D1 binding without an id would be auto-provisioned by `wrangler deploy` (Wrangler 4.163.0).
	const drill = o.backups && o.restoreDrill && cf.production?.restoreDrill?.id ? `, ${JSON.stringify({ binding: RESTORE_DRILL_BINDING, database_name: cf.production.restoreDrill.name, database_id: cf.production.restoreDrill.id })}` : "";
	// R2: media, and the sessions bucket (SESSIONS) when sign-in sessions are on R2 (src/scaffold/sessions.ts).
	const r2 = (env: "staging" | "production", fallback: string) => [{ binding: "MEDIA", bucket_name: cf[env]?.r2?.bucket ?? fallback }, ...(o.sessions === "r2" ? [sessionsBucketBinding(cf, env)].filter(Boolean) : [])].map((b) => JSON.stringify(b)).join(", ");
	// KV: the form outbox, and SESSION (Astro sessions) bound explicitly once provision recorded it. Without an id the
	// Cloudflare adapter adds a bare SESSION binding and Wrangler auto-provisions it on the first deploy, which leaves an
	// orphan "<worker>-session" namespace when that deploy fails (docs/spikes/M8-findings.md).
	const kvJson = (e: "staging" | "production") => {
		const kv = kvBindings(cf, e, !!config.forms.outbox, o.sessions !== "r2");
		return kv.length ? `,\n\t"kv_namespaces": [${kv.map((x) => JSON.stringify(x)).join(", ")}]` : "";
	};
	const vars = workerVars(config, { staging: o.staging, productionHost: o.productionHost });
	// Rate-limit namespaces are account-wide integers: derived from the Worker name so sites don't share one.
	const ns = 1000 + ([...workerName].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 8000) * 2;
	const limiter = (id: number) => JSON.stringify([{ name: "FORM_LIMITER", namespace_id: String(id), simple: { limit: config.forms.rateLimit.limit, period: config.forms.rateLimit.period } }]);
	const stagingEnv = `
	"env": {
		"staging": {
			"name": ${JSON.stringify(`${workerName}-staging`)},
			"vars": ${JSON.stringify(vars.staging)},
			"ratelimits": ${limiter(ns + 1)}${kvJson("staging").replace(/\n\t/g, "\n\t\t\t")},
			"d1_databases": [${d1("staging", `${workerName}-staging-db`)}],
			"r2_buckets": [${r2("staging", `${workerName}-staging-media`)}]${o.ai ? `,
			"ai": { "binding": "AI" }` : ""}${loader("staging") ? `,
			"worker_loaders": [{ "binding": "LOADER" }]` : ""}${self ? `,
			"services": [${JSON.stringify({ binding: "SELF", service: `${workerName}-staging` })}]` : ""}
		}
	}`;
	const singleEnv = `
	// One environment: production. workers.dev serves it until go-live (Worker routes are added by wp2emdash golive, not
	// here, so workers.dev stays on); preview_urls gives every \`wrangler versions upload\` a review link.
	"workers_dev": ${o.live && !o.keepWorkersDev ? "false" : "true"},${o.live && !o.keepWorkersDev ? "\n\t// Live: the domain serves the site, so the workers.dev copy is off (target.keepWorkersDev: true keeps it)." : ""}
	"preview_urls": true`;
	return `// Generated by wp2emdash scaffold. Workers Paid plan required (EmDash Worker > 3 MB).
{
	"$schema": "node_modules/wrangler/config-schema.json",
	"name": ${JSON.stringify(workerName)},
	"main": "./src/worker.ts",
	"compatibility_date": ${JSON.stringify(o.compatibilityDate)},
	"compatibility_flags": ["nodejs_compat"],
	"d1_databases": [${d1("production", `${workerName}-db`)}${drill}],
	"r2_buckets": [${r2("production", `${workerName}-media`)}],
	"vars": ${JSON.stringify(vars.production)},
	"ratelimits": ${limiter(ns)}${kvJson("production")},
	"triggers": { "crons": ["*/5 * * * *"] },${placementJson(o.perf, cf.production?.d1?.location)}${ai}${loader("production") ? `
	// Runs the sandboxed plugins (Cloudflare Worker Loader, Workers Paid).
	"worker_loaders": [{ "binding": "LOADER" }],` : ""}${self ? `
	// The SEO dashboard and Site health read this site's pages, robots.txt and sitemap through itself (a fetch to its own
	// address would skip the Worker: on workers.dev nothing answers, on the domain the old origin would).
	"services": [${JSON.stringify({ binding: "SELF", service: workerName })}],` : ""}
${o.perf ? wranglerPerf(o.perf) : ""}	"observability": { "enabled": true },${o.staging ? stagingEnv : singleEnv}
}
`;
}

/**
 * Bricks sites: the theme style's body font weight (typographyBody, e.g. 300 for a light body font). Other builders do
 * not write bricks-design.json, so their pages keep the browser default (400).
 */
export function bricksBodyWeight(design: { typography?: Record<string, Record<string, unknown>> } | undefined): string {
	const w = Number(design?.typography?.typographyBody?.["font-weight"]);
	return Number.isInteger(w) && w >= 100 && w <= 900 && w !== 400 ? `:root { --body-weight: ${w}; } /* Bricks theme style body weight; bold text is "bolder" than the text around it, as on the live site (${w} → ${w < 400 ? 400 : 700}; a 400 text element → 700) */\n` : "";
}

/**
 * Bricks sites: the header template's look (bricks-design.json `header`) plus how the live menu panel looked when open
 * (audit capture: panel background, item font, overlay, slide direction and timing). Undefined for other builders.
 */
export function bricksHeaderConfig(look: BricksHeaderLook | undefined, menu: MenuCapture | undefined, bodyFont: string): (BricksHeaderLook & { panelStyle?: Record<string, string | number> }) | undefined {
	if (!look || !Object.keys(look).length) return undefined;
	const m = menu as unknown as { panel?: { background?: string; rect?: { width: number } }; overlay?: { background?: string }; itemStyle?: Record<string, string>; animations?: { target: string; name: string; durationMs: number; easing: string; keyframes: Record<string, string>[] }[] } | undefined;
	const slide = m?.animations?.find((a) => a.name === "transform" && /offcanvas|panel|menu/i.test(a.target) && /translate/.test(a.keyframes[0]?.transform ?? ""));
	const from = /translate(?:X)?\(-100%/.test(slide?.keyframes[0]?.transform ?? "") ? "left" : /translate(?:X)?\(100%/.test(slide?.keyframes[0]?.transform ?? "") ? "right" : undefined;
	const it = m?.itemStyle ?? {};
	const COLOR = /^(?:#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i;
	const style: Record<string, string | number> = {
		...(COLOR.test(m?.panel?.background ?? "") ? { bg: m?.panel?.background as string } : {}),
		...(COLOR.test(it.color ?? "") ? { color: it.color as string } : {}),
		...(/^\d{3}$/.test(it.fontWeight ?? "") ? { weight: Number(it.fontWeight) } : {}),
		...(/^\d+(?:\.\d+)?px$/.test(it.lineHeight ?? "") ? { lineHeight: it.lineHeight as string } : {}),
		...(it.fontFamily && bodyFont.replace(/"/g, "").toLowerCase().includes(it.fontFamily.replace(/"/g, "").toLowerCase()) ? { font: "body" } : {}),
		...(COLOR.test(m?.overlay?.background ?? "") ? { overlay: m?.overlay?.background as string } : {}),
		...(from ? { from } : {}),
		...(slide ? { ms: Math.round(slide.durationMs), ease: slide.easing } : {}),
	};
	return { ...look, ...(Object.keys(style).length ? { panelStyle: style } : {}) };
}

/**
 * Bricks sites: the layout the live site draws (bricks-design.json `layout`, src/adapters/bricks/layout.ts) — content
 * width and page gutter (section side padding), and Automatic.css text rules, image radius and button geometry. Other
 * builders do not write bricks-design.json, so nothing is added for them.
 */
export function bricksLayoutTokens(layout: BricksLayout | undefined): string {
	if (!layout) return "";
	const r2 = (n: number) => Math.round(n * 100) / 100;
	const root: string[] = [];
	const rules: string[] = [];
	if (layout.container) root.push(`--container: ${layout.container}px;`);
	const g = layout.gutter;
	if (g?.mobile !== undefined && g.desktop !== undefined) {
		root.push(`--gutter: ${fluid(g.mobile, g.desktop)};`);
		const line = g.mobile + ((g.desktop - g.mobile) * (768 - 390)) / (1440 - 390);
		if (g.tablet !== undefined && Math.abs(g.tablet - line) > 2) rules.push(`@media (min-width: 691px) and (max-width: 999.98px) { :root { --gutter: ${r2(g.tablet)}px; } }`);
	}
	if (layout.imageRadius !== undefined) root.push(`--radius-media: ${r2(layout.imageRadius)}px;`);
	if (layout.paragraphSpacing !== undefined) root.push(`--para-gap: ${r2(layout.paragraphSpacing)}em;`);
	if (layout.button?.size) root.push(`--btn-size: ${fluid(layout.button.size.mobile, layout.button.size.desktop)};`);
	if (/^calc\(\d+(?:\.\d+)?px \+ \d+(?:\.\d+)?ex\)$/.test(layout.textLeading ?? "")) rules.push(`:where(p, li) { line-height: ${layout.textLeading}; }`);
	const WRAP = /^(?:pretty|balance|wrap|stable)$/;
	if (WRAP.test(layout.textWrap ?? "")) rules.push(`body { text-wrap: ${layout.textWrap}; }`);
	if (WRAP.test(layout.headingWrap ?? "")) rules.push(`:where(h1, h2, h3, h4, h5, h6) { text-wrap: ${layout.headingWrap}; }`);
	// Automatic.css rounds every image outside the header; section and column backgrounds are pictures here, not there.
	// Automatic.css links in text: its link colour. The underline stays even where the source has none: a link in a
	// paragraph must be told apart from the text without colour alone (WCAG 1.4.1; verify's axe check gates on it).
	if (layout.link?.color && /^(?:#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(layout.link.color)) rules.push(`.section .prose a:not(.btn) { color: ${layout.link.color}; }`);
	if (layout.imageRadius !== undefined) rules.push(`:where(.section__inner, .site-footer) img:not(.columns__bg) { border-radius: var(--radius-media); }`);
	const b = layout.button;
	const btn = [b?.leading !== undefined ? `line-height: ${b.leading};` : "", b?.border !== undefined ? `border-width: ${r2(b.border)}px;` : ""].filter(Boolean).join(" ");
	if (btn) rules.push(`.section .btn:not(.btn--link, .btn--plain) { ${btn} }`);
	if (!root.length && !rules.length) return "";
	return `/* Bricks layout (theme style container, measured section side padding) and Automatic.css text, image and button rules. */\n${root.length ? `:root { ${root.join(" ")} }\n` : ""}${rules.join("\n")}${rules.length ? "\n" : ""}`;
}
const write = (file: string, data: string | object) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`);
};

function run(cmd: string, args: string[], cwd: string, onLine: (l: string) => void, timeoutMs = 600_000): Promise<{ code: number; out: string }> {
	return new Promise((resolve) => {
		const p = spawn(cmd, args, { cwd, env: { ...process.env, CI: "1", FORCE_COLOR: "0", ASTRO_TELEMETRY_DISABLED: "1" } });
		let out = "";
		const take = (b: Buffer) => {
			const s = b.toString();
			out += s;
			for (const l of s.split("\n")) if (l.trim()) onLine(l.trim().slice(0, 200));
		};
		p.stdout.on("data", take);
		p.stderr.on("data", take);
		const t = setTimeout(() => p.kill("SIGTERM"), timeoutMs);
		p.on("close", (code) => {
			clearTimeout(t);
			resolve({ code: code ?? 1, out });
		});
		p.on("error", (e) => {
			clearTimeout(t);
			resolve({ code: 1, out: String(e) });
		});
	});
}

export interface ScaffoldOptions {
	install?: boolean;
	build?: boolean;
}

export async function runScaffold({ config, paths, reporter }: PhaseContext, opts: ScaffoldOptions = { install: true, build: true }): Promise<GateCheck[]> {
	const checks: GateCheck[] = [];
	const check = (id: string, label: string, ok: boolean, detail?: string) => checks.push({ id, label, ok, ...(detail ? { detail } : {}) });
	if (config.target.kind !== "emdash") {
		check("target", "Target supported by scaffold", false, `target.kind "${config.target.kind}" is planned for M10`);
		return checks;
	}
	const ir = paths.ir;
	const site = readJson<IrSite>(join(ir, "site.json"));
	if (!site) {
		check("ir-present", "Transform output present", false, "Run transform first (ir/site.json missing)");
		return checks;
	}
	const loadDir = (d: string) => (existsSync(join(ir, d)) ? readdirSync(join(ir, d)).filter((f) => f.endsWith(".json")).map((f) => readJson<IrPage>(join(ir, d, f)) as IrPage) : []);
	const pages = loadDir("pages");
	// Blog sites only (transform wrote ir/blog.json): posts collection, taxonomies, bylines, archive routes, feeds.
	const blogPlan = readJson<BlogPlan>(join(ir, "blog.json"));
	const posts = blogPlan ? loadDir("posts").filter((p) => p.kind === "post" && p.post) : [];
	// Custom post types (transform wrote ir/collections.json): their collections, entries, archives.
	const cptPlan = readJson<CptPlan>(join(ir, "collections.json"));
	// WooCommerce catalogue mode with its products collection: the shop sections (product grid) in the editor and docs.
	const shopSite = !!config.shop && !!cptPlan?.collections.some((c) => c.shop);
	const siteBlockTypes = blockTypesFor({ shop: shopSite });
	// WordPress comments (transform wrote ir/comments.json only when WordPress had comments).
	const commentsFile = readJson<CommentsPlan & { items: unknown[] }>(join(ir, "comments.json"));
	const commentsShown = commentsFile ? starterCommentsConfig(commentsFile) : undefined;
	const commentsSite = commentsShown && commentsFile && commentsFile.collections.some((c) => c.form || (commentsFile.migrate && c.approved)) ? commentsShown : undefined;
	/** The import route (@wp2emdash/comments) ships only while there are comments to import. */
	const commentsImport = !!commentsFile?.migrate && commentsFile.items.length > 0;
	const entries = (cptPlan?.collections ?? []).flatMap((c) => loadDir(`entries/${c.slug}`)).filter((p) => p.kind === "entry" && p.entry);
	const partials = site.partials.map((p) => readJson<IrPage>(join(ir, p.file))).filter((p): p is IrPage => !!p);
	// Classic-theme widget areas and the site features the old theme showed (transform: ir/widgets.json, ir/site-features.json).
	const widgetPlan = readJson<WidgetPlan>(join(ir, "widgets.json"));
	// WordPress reusable blocks as EmDash sections (src/transform/sections.ts).
	const sectionsPlan = readJson<SectionsPlan>(join(ir, "sections.json"));
	const features = readJson<SiteFeatures>(join(ir, "site-features.json"));
	const widgetAreas = widgetPlan ? starterWidgetAreas(widgetPlan) : undefined;
	const footerMenu = !site.partials.some((p) => p.role === "footer") && (site.menus.find((m) => m.role === "footer")?.items.length ?? 0) > 0;
	const popups = site.popups.map((p) => readJson<IrPage>(join(ir, p.file))).filter((p): p is IrPage => !!p);

	// ── Inputs from the audit ──────────────────────────────────────────────────
	const designs = readJson<DesignCapture[]>(join(paths.snapshot, "design.json")) ?? [];
	const interactions = readJson<{ menus: MenuCapture[]; headers: HeaderCapture[] }>(join(paths.snapshot, "interactions.json")) ?? { menus: [], headers: [] };
	const fingerprint = readJson<{ uploadsBase?: string; restUploadsBase?: string; hiddenWpPaths?: boolean }>(join(paths.snapshot, "fingerprint.json")) ?? {};
	const manifest = readJson<MediaEntry[]>(join(paths.raw, "media-manifest.json")) ?? [];
	const project = paths.project;
	const sandboxed = config.sandboxedPlugins;
	// A projectDir outside the kit must be empty or a project this kit generated: never write into some other folder.
	if (!project.startsWith(paths.root) && existsSync(project) && readdirSync(project).filter((f) => f !== ".DS_Store").length > 0 && !existsSync(join(project, "wrangler.jsonc")) && !existsSync(join(project, "seed", "seed.json"))) {
		return [{ id: "project-dir", label: "projectDir is empty or a project made by this kit", ok: false, detail: `${project} has other files: point projectDir at an empty folder or at this site's project` }];
	}

	reporter.emit({ type: "step:start", step: "Generate project" });
	const tokens = buildTokens(designs);
	const motion = buildMotion(interactions.menus);

	// Media: live URLs (WordPress stays up during the migration); hidden upload paths rewritten to the public one.
	const library = new Map<number, MediaInfo>(manifest.filter((m) => m.id).map((m) => [m.id as number, { id: m.id, url: m.url, ...(m.alt ? { alt: m.alt } : {}) }]));
	const rewrite = (u: string) => (fingerprint.hiddenWpPaths && fingerprint.restUploadsBase && fingerprint.uploadsBase ? u.replace(fingerprint.restUploadsBase, fingerprint.uploadsBase) : u);
	const media = seedMediaResolver(library, (u) => rewrite(u.startsWith("/") ? `${config.source.url.replace(/\/$/, "")}${u}` : u));

	// Brand assets: copy captured logos/favicon from raw/media into public/brand.
	const legacyFiles: Record<string, string> = {};
	const brandFile = (url: string | undefined, name: string): string | undefined => {
		if (!url) return undefined;
		// Match by uploads path, ignoring WordPress size variants (-32x32, -scaled): the library holds the original.
		const norm = (u: string) => decodeURIComponent(u.split(/[?#]/)[0] ?? "").replace(/^.*\/(?:wp-content\/uploads|storage)\//, "").replace(/-\d+x\d+(?=\.[a-z0-9]+$)/i, "").replace(/-scaled(?=\.[a-z0-9]+$)/i, "").toLowerCase();
		const key = norm(url);
		const entry = manifest.find((m) => m.file && norm(`/storage/${m.file}`) === key);
		if (!entry?.file) return url; // not in the library: keep the live URL, flagged below
		const ext = entry.file.split(".").pop();
		const dest = join(project, "public", "brand", `${name}.${ext}`);
		mkdirSync(dirname(dest), { recursive: true });
		cpSync(join(paths.raw, "media", entry.file), dest);
		const local = `/brand/${name}.${ext}`;
		// The old address keeps working (other sites, email signatures, cached previews): middleware 301s it here.
		try {
			legacyFiles[new URL(url, config.source.url).pathname] = local;
		} catch {}
		return local;
	};
	const header = interactions.headers.find((h) => h.viewport === "desktop") ?? interactions.headers[0];
	const desktopDesign = designs.find((d) => d.viewport === "desktop");

	// Copy the starter (kit-owned files are overwritten; content lives in the database, not in files).
	mkdirSync(project, { recursive: true });
	// The starter's README documents the starter for kit developers; the client gets its own (client-repo.ts).
	cpSync(join(KIT_ROOT, "starter"), project, { recursive: true, filter: (src) => !/node_modules|\/dist\//.test(src) && src !== join(KIT_ROOT, "starter", "README.md") });
	// Forms live in the kit's @wp2emdash/forms package; the project gets its own copy (linked from package.json) so the
	// client repository builds on its own. Files from before the package existed are removed.
	rmSync(join(project, "packages", "forms"), { recursive: true, force: true });
	cpSync(join(KIT_ROOT, "packages", "forms"), join(project, "packages", "forms"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
	for (const old of ["src/forms/deliver.ts", "src/forms/outbox.ts", "src/plugins"]) rmSync(join(project, old), { recursive: true, force: true });
	// SEO & Analytics (@wp2emdash/seo): always copied — the starter reads its tracker list, CSP host table and events
	// (packages/seo/src/analytics); the plugin itself is registered only with seo.panel (below).
	rmSync(join(project, "packages", "seo"), { recursive: true, force: true });
	cpSync(join(KIT_ROOT, "packages", "seo"), join(project, "packages", "seo"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
	const brand = {
		logo: brandFile(header?.scrolled.logoSrc ?? desktopDesign?.logo?.src, "logo"),
		logoOnTop: header?.top.logoSrc && header.top.logoSrc !== header.scrolled.logoSrc ? brandFile(header.top.logoSrc, "logo-on-dark") : undefined,
		favicon: brandFile(desktopDesign?.favicon, "favicon"),
	};
	const lang = (readJson<{ site?: { language?: string } }>(join(paths.raw, "exporter", "probe.json"))?.site?.language ?? "en").split(/[-_]/)[0] ?? "en";
	const trailing = config.target.trailingSlash === "preserve" ? (pages.every((p) => !p.route || p.route.path === "/" || p.route.path.endsWith("/")) ? "always" : "never") : config.target.trailingSlash;
	const baseConfig = buildSiteConfig(config, tokens, motion, interactions.menus, interactions.headers, brand, lang);
	const primaryLabels = (site.menus.find((mm) => mm.role === "primary")?.items ?? []).map((i) => i.label);
	const mobileMenu = interactions.menus.find((mm) => mm.found && mm.viewport === "mobile");
	const desktopMenu = interactions.menus.find((mm) => mm.found && mm.viewport === "desktop");
	const itemPx = (mm?: MenuCapture) => Number.parseFloat((mm as unknown as { itemStyle?: { fontSize?: string } } | undefined)?.itemStyle?.fontSize ?? "");
	// Analytics: the config's choice, else every tracker the audit saw in the old pages' HTML (UA- listed as retired).
	const snapPages = readdirSync(join(paths.snapshot, "pages")).map((f) => readJson<{ trackingIds?: string[]; seo?: { og?: Record<string, string>; verification?: Record<string, string> } }>(join(paths.snapshot, "pages", f)) ?? {});
	// Ownership meta tags (Search Console etc.) from any captured page.
	const verification = Object.assign({}, ...snapPages.map((p) => p.seo?.verification ?? {})) as Record<string, string>;
	const audited = [...new Set(snapPages.flatMap((p) => p.trackingIds ?? []))];
	// og:locale as the SEO plugin published it (en_US); EmDash's head does not emit one.
	const ogLocale = snapPages.map((p) => p.seo?.og?.["og:locale"]).find((l) => l && /^[a-z]{2}(?:_[A-Z]{2})?$/.test(l));
	// Cloudflare Web Analytics site of the domain (read-only, build token): its site tag for Visits, and whether
	// Cloudflare injects the beacon itself (then a beacon found in the old HTML is not loaded a second time).
	const cfRecord = readJson<{ accountId?: string; production?: { accountId?: string } }>(join(paths.root, "cloudflare.json")) ?? {};
	const cfCreds: { token?: string; accountId?: string } = config.analytics === false ? {} : credentialsFor("production", loadSiteEnv(paths.root), cfRecord as never);
	const rum = await lookupRumSite({ ...(cfCreds.token ? { token: cfCreds.token } : {}), ...(cfCreds.accountId ? { accountId: cfCreds.accountId } : {}), host: new URL(config.target.productionUrl).host });
	const analytics = carriedAnalytics(config.analytics, detectFromSnapshot(paths.snapshot, audited), rum);
	const hasAnalytics = hasCarried(analytics);
	if (analytics && hasAnalytics) reporter.emit({ type: "log", level: "info", message: `analytics carried over (production domain only): ${describeCarried(analytics)}${rum ? `; Cloudflare Web Analytics site found${rum.autoInstall ? " (beacon added by Cloudflare)" : ""}` : ""}` });
	// Bricks: the header template's own look (container, toggle, buttons, offcanvas panel) with the captured panel style.
	const bricksDesignOut = readJson<{ typography?: Record<string, Record<string, unknown>>; layout?: BricksLayout; header?: BricksHeaderLook; entranceAnimations?: number }>(join(paths.reports, "transform", "bricks-design.json"));
	const bricksHeader = bricksHeaderConfig(bricksDesignOut?.header, mobileMenu, tokens.fonts.body);
	const siteWidgets = carriedWidgets(config.siteWidgets, paths.ir);
	if (siteWidgets.length) reporter.emit({ type: "log", level: "info", message: `site widgets (production domain only): ${siteWidgets.map((w) => `${w.provider} ${w.id}`).join(", ")}` });
	const siteConfig = {
		...baseConfig,
		header: { ...baseConfig.header, ...(bricksHeader ? { bricks: bricksHeader } : {}), ...(features?.headerSearch ? { search: true } : {}), panelExtras: panelExtras(interactions.menus, primaryLabels, (site.menus.find((mm) => mm.role === "secondary")?.items ?? []).filter((i) => i.button).map((i) => i.label)), ...(Number.isFinite(itemPx(mobileMenu)) ? { panelItemSize: Number.isFinite(itemPx(desktopMenu)) ? fluid(itemPx(mobileMenu), itemPx(desktopMenu)) : `${itemPx(mobileMenu)}px` } : {}) },
		trailingSlash: trailing,
		...(hasAnalytics ? { analytics } : {}),
		// Trackers managed in SEO & Analytics, starting from `analytics`; seo.panel false or analytics: false turn it off.
		...(config.seo.panel && config.analytics !== false ? { analyticsAdmin: true } : {}),
		...(ogLocale ? { ogLocale } : {}),
		// Chat / reviews badge / consent tool by provider + ID (src/scaffold/widgets.ts); the CSP allows their hosts only.
		...(siteWidgets.length ? { siteWidgets } : {}),
		...(Object.keys(legacyFiles).length ? { legacyFiles } : {}),
		// WordPress numeric links (/?p=40, /?page_id=40) keep resolving: post id → path of each published page/post.
		wpIds: Object.fromEntries([...pages, ...posts.filter((p) => p.post?.visibility === "public"), ...entries].flatMap((p) => (p.source.wpId && p.route?.path && p.source.status === "publish" ? [[String(p.source.wpId), p.route.path]] : []))),
		...(blogPlan ? { blog: starterBlogConfig(blogPlan) } : {}),
		...(cptPlan && starterCollectionsConfig(cptPlan).length ? { collections: starterCollectionsConfig(cptPlan) } : {}),
		...(commentsSite ? { comments: commentsSite } : {}),
		...(Object.keys(verification).length ? { verification } : {}),
		// Where the old theme showed widget areas (footer columns, blog sidebar), visible breadcrumbs, a classic footer menu.
		...(widgetAreas ? { widgetAreas } : {}),
		...(features?.breadcrumbs ? { breadcrumbs: { pages: features.breadcrumbs.pages, posts: features.breadcrumbs.posts, ...(features.breadcrumbs.home ? { home: features.breadcrumbs.home } : {}) } } : {}),
		...(footerMenu ? { footerMenu: true } : {}),
		// Multilingual (WPML / Polylang, src/transform/multilingual.ts): languages, their URL directory and hreflang. The
		// starter reads it for <html lang>, hreflang alternates, the language switcher and per-language menus.
		...(site.i18n?.supported ? { i18n: { defaultLang: site.i18n.defaultLang, languages: site.i18n.languages.map((l) => ({ code: l.code, prefix: l.prefix, hreflang: l.hreflang, label: l.label, ...(l.home ? { home: l.home } : {}) })) } } : {}),
		// Structured data: the business (from the live site's JSON-LD) and each page's schema type (AboutPage, ContactPage…).
		structuredData: {
			...(site.business ? { business: site.business } : {}),
			pageTypes: Object.fromEntries([
				...pages.flatMap((p) => {
					const t = (p.seo.jsonLdTypes ?? []).flatMap((x) => x.split("+")).find((x) => /^(AboutPage|ContactPage|FAQPage|CollectionPage|ItemPage|ProfilePage|CheckoutPage|MedicalWebPage)$/.test(x));
					return p.route && t ? [[p.route.path, t]] : [];
				}),
				// Custom post type archives list entries: CollectionPage (entries keep WebPage).
				...(cptPlan?.collections ?? []).flatMap((c) => (c.archive && c.routable ? [[c.archive, "CollectionPage"]] : [])),
			]),
		},
	};
	// Fonts: self-host Google Fonts (faster, no swap shift, no visitor IPs to Google); the Google link stays as fallback.
	let fontsCss = "/* No self-hosted fonts (none on Google Fonts, or the download failed). */\n";
	if (siteConfig.fonts.googleHref) {
		try {
			// Only styles Google has (a refused request would leave the site without its fonts, render-blocking).
			const resolved = await resolveGoogleHref(siteConfig.fonts.googleHref);
			if (resolved.reduced.length || resolved.dropped.length) reporter.emit({ type: "log", level: resolved.dropped.length ? "warn" : "info", message: `Google Fonts: ${[...resolved.reduced, ...resolved.dropped.map((d) => `${d} not on Google Fonts (system fallback)`)].join("; ")}` });
			if (resolved.href) siteConfig.fonts.googleHref = resolved.href;
			else {
				const { googleHref: _g, ...rest } = siteConfig.fonts;
				siteConfig.fonts = rest;
			}
		} catch (e) {
			reporter.emit({ type: "log", level: "warn", message: `Google Fonts could not be checked, every family kept: ${(e as Error).message}` });
		}
	}
	if (siteConfig.fonts.googleHref) {
		try {
			const hosted = await selfHostGoogleFonts(siteConfig.fonts.googleHref, join(project, "public"), { body: siteConfig.fonts.body, display: siteConfig.fonts.display, displayWeight: siteConfig.fonts.displayWeight ?? 400 });
			// Every family the site's text uses must be in the self-hosted CSS; otherwise the Google link is kept (a build
			// once shipped without its body font). The log names the families so a short result is visible.
			const hostedFamilies = [...new Set([...(hosted?.css ?? "").matchAll(/font-family:\s*'([^']+)'/g)].map((m) => m[1] as string))];
			const missing = hosted ? missingFamilies(siteConfig.fonts.googleHref, hostedFamilies) : [];
			if (hosted && missing.length) write(join(paths.reports, "scaffold", "google-fonts-answer.css"), `/* ${siteConfig.fonts.googleHref} */\n${hosted.source}`);
			if (hosted && missing.length) reporter.emit({ type: "log", level: "warn", message: `fonts not self-hosted (Google Fonts kept): ${missing.join(", ")} missing from the download (got ${hostedFamilies.join(", ") || "nothing"}, ${hosted.files} files)` });
			else if (hosted) {
				fontsCss = hosted.css;
				const { googleHref: _g, ...rest } = siteConfig.fonts;
				siteConfig.fonts = { ...rest, selfHosted: true, preload: hosted.preload };
				reporter.emit({ type: "log", level: "info", message: `fonts self-hosted: ${hosted.files} files (${hostedFamilies.join(", ")}), ${hosted.preload.length} preloaded` });
			}
		} catch (e) {
			reporter.emit({ type: "log", level: "warn", message: `fonts not self-hosted (Google Fonts kept): ${(e as Error).message}` });
		}
	}
	write(join(project, "src", "styles", "fonts.css"), fontsCss);
	// Adobe Fonts: the live site's project embed is kept (licence tied to the kit); the CSP allows Typekit only then.
	{
		const htmlDir = join(paths.snapshot, "html");
		const kit = typekitKit(existsSync(htmlDir) ? readdirSync(htmlDir).filter((f) => f.endsWith(".html")).sort().map((f) => readFileSync(join(htmlDir, f), "utf8")) : []);
		if (kit.href) {
			siteConfig.fonts = { ...siteConfig.fonts, typekitHref: kit.href };
			reporter.emit({ type: "log", level: "info", message: `Adobe Fonts project kept: ${kit.href} (Typekit allowed in the CSP)` });
		} else if (kit.jsKit) reporter.emit({ type: "log", level: "warn", message: `Adobe Fonts: the live site uses the JavaScript embed (kit ${kit.jsKit}); switch the project to the CSS embed in Adobe Fonts and rerun scaffold to keep its fonts` });
	}
	// Calm entrance motion: the owner's setting, else on for a Bricks or Elementor site whose live pages animate content on entry.
	const elementorAnimations = readJson<{ entranceAnimations?: number }>(join(paths.reports, "transform", "elementor-design.json"))?.entranceAnimations ?? 0;
	const entranceMotion = config.motion ?? ((bricksDesignOut?.entranceAnimations ?? 0) >= 3 || elementorAnimations >= 3 ? "calm" : undefined);
	if (entranceMotion === "calm") (siteConfig as { motion?: string }).motion = "calm";
	// Footer credit (kit.config credit, default "Website by PixelKraft"): only when the migrated footer has none of its own.
	const footerFile = site.partials.find((p) => p.role === "footer")?.file;
	const footerText = JSON.stringify((footerFile ? readJson<IrPage>(join(ir, footerFile)) : undefined)?.sections ?? []);
	const credit = footerCredit(config.credit, footerText);
	if (credit) (siteConfig as { credit?: unknown }).credit = credit;
	// Business name, address, phone and hours in the footer (kit.config business.footer): not when the migrated footer
	// or its widget areas already show the street address or phone.
	const footerWidgetsText = JSON.stringify((widgetPlan?.areas ?? []).filter((a) => a.shown && a.placement === "footer").map((a) => a.widgets));
	const contact = businessFooter(config.business.footer, site.business, `${footerText} ${footerWidgetsText}`);
	if (contact.show) (siteConfig as { businessFooter?: boolean }).businessFooter = true;
	else if (contact.why === "footer-has-it") reporter.emit({ type: "log", level: "info", message: "footer contact block left out: the migrated footer already shows the address or phone" });
	// Background videos on phones too (owner choice per site; default: phones keep the picture).
	if (config.performance.phoneVideo) (siteConfig as { phoneVideo?: boolean }).phoneVideo = true;
	// Sharing cards (@wp2emdash/og, on by default): fonts as TTF, colours from the tokens, the logo; og: { cards: false } turns them off.
	rmSync(join(project, "packages", "og"), { recursive: true, force: true });
	let og: OgCardOptions | undefined;
	if (config.og.cards) {
		try {
			const productionHost = new URL(siteConfig.productionUrl).host.replace(/^www\./, "");
			og = { siteName: config.name, domain: productionHost, ...(brand.logo?.startsWith("/") ? { logo: brand.logo } : {}), colors: ogColors(tokens.css), fonts: await ogFonts(join(project, "public"), { display: siteConfig.fonts.display, body: siteConfig.fonts.body, ...(siteConfig.fonts.displayWeight ? { displayWeight: siteConfig.fonts.displayWeight } : {}) }), ...(siteConfig.fonts.displayWeight ? { displayWeight: siteConfig.fonts.displayWeight } : {}) };
			cpSync(join(KIT_ROOT, "packages", "og"), join(project, "packages", "og"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
			(siteConfig as { ogCards?: boolean }).ogCards = true;
			reporter.emit({ type: "log", level: "info", message: "sharing cards on (@wp2emdash/og)" });
		} catch (e) {
			reporter.emit({ type: "log", level: "warn", message: `sharing cards off: ${(e as Error).message}` });
		}
	}
	// SEO & Analytics plugin (@wp2emdash/seo, on by default); seo: { panel: false } turns the whole suite off.
	// IndexNow key: derived from the production host (stable across reruns, nothing to store); its file sits at the
	// domain root so it covers every URL. Submissions start once production.live is set (after the switch).
	const indexNowKey = createHash("sha256").update(`indexnow:${new URL(siteConfig.productionUrl).host}`).digest("hex").slice(0, 32);
	for (const f of existsSync(join(project, "public")) ? readdirSync(join(project, "public")) : []) if (/^[0-9a-f]{32}\.txt$/.test(f) && f !== `${indexNowKey}.txt`) rmSync(join(project, "public", f));
	if (config.seo.panel) writeFileSync(join(project, "public", `${indexNowKey}.txt`), indexNowKey);
	else rmSync(join(project, "public", `${indexNowKey}.txt`), { force: true });
	// Agentic Resource Discovery manifest (starter/src/utils/ard.ts): a static file, so agents and Lighthouse's
	// "Agentic Browsing" check get it from the asset layer at once instead of a rendered 404.
	mkdirSync(join(project, "public", ".well-known"), { recursive: true });
	writeFileSync(join(project, "public", ".well-known", "ard.json"), `${JSON.stringify(ardManifest({ name: config.name, productionUrl: siteConfig.productionUrl }), null, "\t")}\n`);
	// Term archives the site serves (blog and collection taxonomies): the SEO plugin finds an archive's stored SEO by its address.
	const archiveBases = [...(blogPlan?.taxonomies ?? []), ...(cptPlan?.taxonomies ?? [])].map((t) => ({ taxonomy: t.name, base: t.base })).filter((t, i, all) => all.findIndex((x) => x.taxonomy === t.taxonomy) === i);
	const seoPanel = config.seo.panel ? { productionUrl: siteConfig.productionUrl, lang: siteConfig.lang, titleSeparator: /\s([-–—|·•])\s/.exec(pages.find((p) => p.route?.isFrontPage)?.seo.title ?? "")?.[1] ?? "-", collections: [...(blogPlan ? ["pages", "posts"] : ["pages"]), ...(cptPlan?.collections ?? []).filter((c) => c.routable).map((c) => c.slug)], ...(og ? { ogCards: true } : {}), ...(archiveBases.length ? { archives: archiveBases } : {}), ...(contact.show ? { businessFooter: true } : {}), indexNow: { key: indexNowKey, live: !!readJson<CloudflareResources>(join(paths.root, "cloudflare.json"))?.production?.live }, ...(config.analytics !== false ? { analytics: analyticsOptions({ seed: analytics, ...(cfCreds.accountId ? { accountId: cfCreds.accountId } : {}), ...(rum ? { rum } : {}), stateFile: paths.state, ...(Object.keys(verification).length ? { verification } : {}) }) } : {}) } : undefined;
	// Site health & monthly report (@wp2emdash/health, on by default); health: false turns it off.
	rmSync(join(project, "packages", "health"), { recursive: true, force: true });
	const health = healthOptions({
		config,
		productionUrl: siteConfig.productionUrl,
		live: !!readJson<CloudflareResources>(join(paths.root, "cloudflare.json"))?.production?.live,
		...(brand.logo ? { logo: brand.logo } : {}),
		colors: ogColors(tokens.css),
		...(seoPanel ? { seo: { titleSeparator: seoPanel.titleSeparator, ...(og ? { ogCards: true } : {}) } } : {}),
		...(analytics && hasAnalytics ? { analyticsSeed: analytics } : {}),
		...(rum?.autoInstall ? { zoneBeacon: true } : {}),
		visits: { ...(cfCreds.accountId ? { accountId: cfCreds.accountId } : {}), ...(rum?.siteTag ? { siteTag: rum.siteTag } : {}) },
		...(await mailBaselineFrom(join(paths.root, "cutover")).then((mail) => (mail ? { mail } : {}))),
		// Old WordPress addresses that moved or were not carried over: Missing pages suggests them first (client data:
		// written into this project's astro.config only).
		oldUrls: oldUrlMap({ urls: readJson<{ path: string; status?: number; wp?: { id: number; type?: string } }[]>(join(paths.snapshot, "urls.json")) ?? [], items: readJson<{ items?: { id: number; type: string; link: string }[] }>(join(paths.snapshot, "discovery.json"))?.items ?? [], wpIds: siteConfig.wpIds }),
	});
	if (health) {
		cpSync(join(KIT_ROOT, "packages", "health"), join(project, "packages", "health"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
		reporter.emit({ type: "log", level: "info", message: `site health on (@wp2emdash/health): alerts to ${health.alertsTo.length} address(es), monthly report to ${health.reportTo.length}${health.mail ? `, mail DNS baseline of ${health.mail.records.length} record(s)` : ", no mail DNS baseline yet (cutover preflight)"}${health.oldUrls ? `, ${Object.keys(health.oldUrls).length} old WordPress address(es) for Missing pages` : ""}${health.live ? "" : "; emails start once production.live is set"}` });
		if (!health.alertsTo.length) reporter.emit({ type: "log", level: "warn", message: "site health: no alert recipients (set health.alertsTo or email.stagingTo in kit.config.ts); admins can add them on the page" });
		// CSP violation reports (Site health → Security): the public CSP names the plugin's route (starter middleware).
		if (health.cspReports !== false) (siteConfig as { cspReport?: string }).cspReport = CSP_REPORT_PATH;
	}
	// Privacy & Consent (@wp2emdash/consent, on by default; consent: false turns it off): always copied — the starter's
	// middleware and Consent component import it; the plugin is registered and the banner configured only when on.
	rmSync(join(project, "packages", "consent"), { recursive: true, force: true });
	cpSync(join(KIT_ROOT, "packages", "consent"), join(project, "packages", "consent"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
	const consent = consentScaffold({
		config,
		productionUrl: siteConfig.productionUrl,
		irDir: ir,
		pages: pages.flatMap((p) => (p.source.status === "publish" && p.route?.path ? [{ path: p.route.path, slug: p.source.slug, title: p.title }] : [])),
		siteWidgets,
		analytics: { admin: !!seoPanel?.analytics, ...(analytics && hasAnalytics ? { seed: analytics } : {}), ...(rum?.autoInstall ? { zoneBeacon: true } : {}) },
		trailingSlash: trailing,
	});
	if (consent) {
		(siteConfig as { consent?: unknown }).consent = consent.site;
		reporter.emit({ type: "log", level: "info", message: `privacy & consent on (@wp2emdash/consent): banner "${consent.mode}" — ${consent.why}${consent.site.defaults.policy ? `; privacy policy ${consent.site.defaults.policy}` : "; no privacy policy page found (admins pick one)"}` });
	}
	// Backups & Restore (@wp2emdash/backups, on by default); backups: false turns it off.
	rmSync(join(project, "packages", "backups"), { recursive: true, force: true });
	const cfNow = readJson<CloudflareResources>(join(paths.root, "cloudflare.json"));
	const backups = backupsOptions({ config, productionUrl: siteConfig.productionUrl, live: !!cfNow?.production?.live, ...(cfNow?.production?.d1?.name ? { database: cfNow.production.d1.name } : {}) });
	if (backups) {
		cpSync(join(KIT_ROOT, "packages", "backups"), join(project, "packages", "backups"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
		reporter.emit({ type: "log", level: "info", message: `backups on (@wp2emdash/backups): nightly at ~${backups.hourUtc ?? "01–03"} UTC, keep ${backups.retention?.daily} daily + ${backups.retention?.monthly} monthly, alerts to ${backups.alertsTo.length} address(es)${backups.offsite ? `, off-site copy to ${new URL(backups.offsite.endpoint).host} (set BACKUP_S3_ACCESS_KEY_ID / BACKUP_S3_SECRET_ACCESS_KEY on the Worker)` : ""}${backups.restoreDrill ? `, restore test every ${backups.restoreDrill.everyDays} days` : ""}` });
		if (backups.restoreDrill && !cfNow?.production?.restoreDrill?.id) reporter.emit({ type: "log", level: "info", message: `backups: no restore-test database recorded in cloudflare.json, so the monthly restore test runs as a dry run (no write); \`wp2emdash provision ${config.slug}\` creates it (${config.slug}-restore-drill-db) and the next scaffold binds it as ${RESTORE_DRILL_BINDING}` });
	}
	// Media Assistant (@wp2emdash/media, on by default); media: false turns it off.
	rmSync(join(project, "packages", "media"), { recursive: true, force: true });
	const mediaAssistant = mediaOptions({ config, productionUrl: siteConfig.productionUrl });
	if (mediaAssistant) {
		cpSync(join(KIT_ROOT, "packages", "media"), join(project, "packages", "media"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
		reporter.emit({ type: "log", level: "info", message: `media assistant on (@wp2emdash/media): AI alt text ${mediaAssistant.aiAlt ? "on (Workers AI binding AI)" : config.sensitiveData ? "off (sensitiveData)" : "off"}, upload queue ${mediaAssistant.autoOptimize ? "on" : "off"}, max ${mediaAssistant.limits?.maxDimension ?? 2500} px` });
	}
	// WordPress comments import route (@wp2emdash/comments): only while the site has comments to import.
	rmSync(join(project, "packages", "comments"), { recursive: true, force: true });
	if (commentsImport) {
		cpSync(join(KIT_ROOT, "packages", "comments"), join(project, "packages", "comments"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
		reporter.emit({ type: "log", level: "info", message: `comments import route on (@wp2emdash/comments): ${commentsFile?.items.length} comment(s) to load; forms ${commentsFile?.collections.map((c) => `${c.slug} ${c.form ? "on" : "off"}`).join(", ")}` });
	}
	// Change requests (@wp2emdash/change-requests, on by default); changeRequests: false turns it off.
	rmSync(join(project, "packages", "change-requests"), { recursive: true, force: true });
	const changeRequests = changeRequestsOptions({ config, productionUrl: siteConfig.productionUrl, collections: blogPlan ? ["pages", "posts"] : ["pages"] });
	if (changeRequests) {
		cpSync(join(KIT_ROOT, "packages", "change-requests"), join(project, "packages", "change-requests"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
		reporter.emit({ type: "log", level: "info", message: `change requests on (@wp2emdash/change-requests): new requests email ${changeRequests.agencyTo.length} agency address(es)${changeRequests.webhook ? `, webhook to ${new URL(changeRequests.webhook).host} (set CHANGE_REQUESTS_WEBHOOK_SECRET on the Worker)` : ""}, closed requests kept ${changeRequests.retentionMonths ?? 12} months` });
		if (!changeRequests.agencyTo.length) reporter.emit({ type: "log", level: "warn", message: "change requests: no agency address (changeRequests.agencyTo / email.stagingTo): new requests will not be emailed" });
	}
	// Motion (@wp2emdash/motion; the panel on by default, motionPanel: false removes it): always copied — the starter's
	// layout and middleware import its settings module; the plugin is registered and the settings read only when on.
	// The motion itself stays off until an admin turns it on (pages unchanged until then).
	rmSync(join(project, "packages", "motion"), { recursive: true, force: true });
	cpSync(join(KIT_ROOT, "packages", "motion"), join(project, "packages", "motion"), { recursive: true, filter: (src) => !/node_modules/.test(src) });
	const motionPanel = motionOptions({ config, productionUrl: siteConfig.productionUrl, siteEntrance: entranceMotion === "calm" ? "calm" : "standard" });
	if (motionPanel) {
		(siteConfig as { motionPanel?: boolean }).motionPanel = true;
		reporter.emit({ type: "log", level: "info", message: `motion panel on (@wp2emdash/motion): every option off until an admin turns it on; entrances as built (${motionPanel.siteEntrance})` });
	}
	// Performance package (src/scaffold/perf.ts): route-cache defaults, hashed brand files with sizes, favicons.
	const perf = await perfSite(join(project, "public"), config.performance, brand, siteConfig.header.logoHeight);
	Object.assign(siteConfig, perf.site, rewarmSiteConfig(config.performance, { live: !!cfNow?.production?.live, url: siteConfig.productionUrl }), { header: { ...siteConfig.header, ...perf.header } }, brandHashes(join(project, "public"), brand));
	// WordPress addresses with no page here (feeds, search, archives, attachment pages, query forms): transform's rule
	// set (ir/wp-urls.json), applied by the middleware; verify judges every audited URL with the same rules.
	const wpUrlPlan = readJson<{ rules: WpUrlRules }>(join(ir, "wp-urls.json"));
	if (wpUrlPlan) (siteConfig as { wpUrls?: WpUrlRules }).wpUrls = { ...wpUrlPlan.rules, trailingSlash: trailing };
	// Customizer Additional CSS, only when the owner decided "carry": its own file, linked after the starter's CSS.
	mkdirSync(join(project, "public", "styles"), { recursive: true });
	for (const f of readdirSync(join(project, "public", "styles"))) if (/^custom-[0-9a-f]{10}\.css$/.test(f)) rmSync(join(project, "public", "styles", f));
	const carriedCss = readJson<{ decision: string | null; css: string }>(join(ir, "custom-css.json"));
	if (carriedCss?.decision === "carry" && carriedCss.css.trim()) {
		const sheet = customStylesheet(carriedCss.css);
		writeFileSync(join(project, "public", "styles", sheet.file), sheet.content);
		(siteConfig as { customCss?: string }).customCss = `/styles/${sheet.file}`;
	}
	// Content-hashed names for the site's own scripts and stylesheets (cached for a year; starter utils/assets.ts).
	(siteConfig as { assets?: Record<string, string> }).assets = hashStaticAssets(join(project, "public"));
	write(join(project, "src", "site.config.json"), siteConfig);
	write(join(project, "src", "styles", "tokens.css"), tokens.css + bricksBodyWeight(bricksDesignOut) + bricksLayoutTokens(bricksDesignOut?.layout) + headerTokens(interactions.headers, siteConfig.header.breakpoint));
	write(join(project, "src", "styles", "motion.css"), motion.css);
	const basePath = join(project, "src", "styles", "base.css");
	write(basePath, applyStackBreakpoint(readFileSync(basePath, "utf8"), stackBreakpoint(designs)));

	// Forms (generated files are cleared first so removed forms do not linger)
	for (const f of existsSync(join(project, "src", "forms")) ? readdirSync(join(project, "src", "forms")) : []) if (f.endsWith(".json")) rmSync(join(project, "src", "forms", f));
	const forms: FormDefinitionOut[] = [];
	// Every provider extract wrote: Fluent Forms in its REST shape, the others (plugin exports) with a ready definition.
	const formsDir = join(paths.raw, "forms");
	const scaffoldOverrides = await loadOverrides(paths.overrides);
	const formFiles = existsSync(formsDir) ? readdirSync(formsDir).flatMap((p) => (statSync(join(formsDir, p)).isDirectory() ? readdirSync(join(formsDir, p)).filter((f) => f.endsWith(".json")).map((f) => join(formsDir, p, f)) : [])) : [];
	{
		for (const file of formFiles) {
			const raw = readJson<{ id: string; title: string; status: string; form?: { form_fields?: Record<string, unknown> }; settings?: Record<string, unknown>; definition?: FormDefinitionOut }>(file);
			if (!raw || !/^publish(ed)?$/.test(raw.status)) continue; // never "unpublished"
			// The owner moved this form elsewhere (overrides.ts → integrations "form:<provider>:<id>": replace | drop).
			const provider = file.split(/[\\/]/).at(-2) ?? "";
			const decision = scaffoldOverrides.integrations[`form:${provider}:${raw.id}`];
			if (decision === "replace" || decision === "drop") {
				reporter.emit({ type: "log", level: "info", message: `form ${provider} #${raw.id} not rebuilt: integration decision "${decision}" in overrides.ts` });
				continue;
			}
			const base: FormDefinitionOut | undefined = raw.definition ? { ...raw.definition, warnings: raw.definition.warnings ?? [], ...(config.sensitiveData ? { sensitive: true } : {}) } : raw.form ? fluentFormToDefinition({ ...raw, form: raw.form }, config.sensitiveData) : undefined;
			if (!base) continue;
			const def = applySensitivePolicy(applyUploadPolicy(base, config.forms.uploads, config.sensitiveData), config.forms.sensitive, config.forms.notice);
			forms.push(def);
			if (def.withheld?.length) reporter.emit({ type: "log", level: "info", message: `${def.id}: not collected under forms.sensitive="${config.forms.sensitive}": ${def.withheld.join(", ")}` });
			const { warnings: _w, withheld: _h, ...out } = def;
			write(join(project, "src", "forms", `${def.id}.json`), out);
		}
	}
	// Bricks form elements: definitions taken from the element settings by transform (ir/forms, recipients never copied).
	const irForms = join(paths.ir, "forms");
	for (const f of existsSync(irForms) ? readdirSync(irForms).filter((x) => x.endsWith(".json")) : []) {
		const raw = readJson<FormDefinitionOut>(join(irForms, f));
		if (!raw) continue;
		const def = applySensitivePolicy(applyUploadPolicy({ ...raw, ...(config.sensitiveData ? { sensitive: true } : {}) }, config.forms.uploads, config.sensitiveData), config.forms.sensitive, config.forms.notice);
		forms.push(def);
		if (def.withheld?.length) reporter.emit({ type: "log", level: "info", message: `${def.id}: not collected under forms.sensitive="${config.forms.sensitive}": ${def.withheld.join(", ")}` });
		const { warnings: _w, withheld: _h, ...out } = def;
		write(join(project, "src", "forms", `${def.id}.json`), out);
	}

	// File upload fields (@wp2emdash/forms uploads.ts): the download route and the hourly clean-up only on sites that
	// have them; the Worker secret FORM_FILE_SECRET signs the one-time links (a random one in .dev.vars for local runs).
	const formUploads = forms.some((f) => f.fields.some((x) => x.type === "file"));
	if (formUploads) {
		write(join(project, "src", "site.config.json"), { ...siteConfig, formUploads: true });
		reporter.emit({ type: "log", level: "warn", message: `forms with file uploads: set the Worker secret that signs the download links before testing them (npx wrangler secret put FORM_FILE_SECRET — any random text of 16+ characters, in every environment); files are kept ${config.forms.uploads ? config.forms.uploads.days : 30} days under backups/form-uploads/ in the MEDIA bucket` });
	} else rmSync(join(project, "src", "pages", "api", "forms", "file.ts"), { force: true });
	// The password form's endpoint, only on sites with password-protected pages or posts (src/transform/protected.ts).
	const protectedDocs = [...pages, ...posts].filter((d) => d.access?.as === "protect");
	if (protectedDocs.length) reporter.emit({ type: "log", level: "info", message: `${protectedDocs.length} password-protected page(s)/post(s) behind the password page (noindex, never cached); optional Worker secret ACCESS_SECRET strengthens the unlock cookies` });
	else rmSync(join(project, "src", "pages", "api", "access.ts"), { force: true });
	for (const f of forms) for (const n of f.notes ?? []) reporter.emit({ type: "log", level: "info", message: `${f.id}: ${n}` });

	// Seed (with the migrated content for local preview)
	const sep = /\s([-–—|·•])\s/.exec(pages.find((p) => p.route?.isFrontPage)?.seo.title ?? "")?.[1] ?? "-";
	const drops: string[] = [];
	const seed = buildSeed({ name: config.name, site, pages, partials, popups, media, titleSeparator: sep, forms, includeContent: true, onDrop: (m) => drops.push(m), ...(blogPlan ? { blog: { plan: blogPlan, posts } } : {}), ...(cptPlan?.collections.length ? { collections: { plan: cptPlan, entries } } : {}), ...(widgetPlan ? { widgets: widgetPlan } : {}), ...(sectionsPlan?.sections.length ? { sections: sectionsPlan.sections } : {}), ...(commentsFile?.collections.some((c) => c.form) ? { comments: { form: commentsFile.collections.filter((c) => c.form).map((c) => c.slug) } } : {}), ...(shopSite ? { shop: true } : {}) });
	for (const d of drops) reporter.emit({ type: "log", level: "info", message: `not stored (no matching field): ${d}` });
	write(join(project, "seed", "seed.json"), seed);

	// package.json, astro.config.mjs, wrangler.jsonc
	// Compatibility date: keep the project's existing one (a rerun must not silently change runtime behaviour);
	// a new (or under-a-week-old) one uses a week back, because the local workerd binary can lag today's date by a few days.
	const prevWrangler = existsSync(join(project, "wrangler.jsonc")) ? readFileSync(join(project, "wrangler.jsonc"), "utf8") : "";
	const weekBack = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
	const kept = /"compatibility_date":\s*"(\d{4}-\d{2}-\d{2})"/.exec(prevWrangler)?.[1];
	const today = kept && kept < weekBack ? kept : weekBack;
	const workerName = `${config.slug}`.replace(/[^a-z0-9-]/g, "-");
	// Cloudflare resource ids (created once, owner-approved) live in sites/<slug>/cloudflare.json.
	const cf = readJson<CloudflareResources>(join(paths.root, "cloudflare.json")) ?? {};
	// One environment (production) unless the site opted into staging (src/core/environments.ts).
	const envs = siteEnvironments(config, cf as never);
	reporter.emit({ type: "log", level: "info", message: envs.staging ? `environments: staging + production (staging: ${envs.why})` : "environments: production only (single environment; staging is opt-in: target.staging)" });
	const deployUrls = { staging: cf.staging?.worker?.url, production: cf.production?.live ? siteConfig.productionUrl : (cf.production as { worker?: { url?: string } } | undefined)?.worker?.url };
	const deployAccount = { ...((cfRecord.production?.accountId ?? cfRecord.accountId) ? { accountId: (cfRecord.production?.accountId ?? cfRecord.accountId) as string } : {}) };
	const versionsDeploy0 = versionsDeployScript(withDeployCheck(withWarmup(deployScripts({ staging: envs.staging, stagingFingerprint: cf.staging?.d1?.fingerprint, productionFingerprint: cf.production?.d1?.fingerprint }), deployUrls, config.performance), deployUrls, config.performance), deployAccount);
	// pnpm deploy:production with its own credentials, like versions:deploy (scripts/deploy-production.mjs).
	const deployProduction = deployProductionScript(versionsDeploy0.scripts, deployAccount);
	// Same for deploy:staging (sites with staging), in staging's account when it has its own.
	const stagingAccount = (cfRecord as { staging?: { accountId?: string } }).staging?.accountId;
	const deployStaging = deployEnvScript("staging", deployProduction.scripts, stagingAccount ? { accountId: stagingAccount } : deployAccount);
	// And the unattended production deploy CI runs (ci:deploy:production, with the pinned fingerprint).
	const ciDeployProduction = deployChainScript("ci:deploy:production", deployStaging.scripts, deployAccount);
	const versionsDeploy = { scripts: ciDeployProduction.scripts, file: versionsDeploy0.file };
	write(join(project, "package.json"), {
		name: `${config.slug}-site`,
		version: "0.1.0",
		private: true,
		type: "module",
		engines: { node: STACK.node },
		packageManager: `pnpm@${STACK.pnpm}`,
		emdash: { label: config.name, seed: "seed/seed.json" },
		// The Cloudflare adapter flattens wrangler.jsonc at BUILD time: the environment is chosen with CLOUDFLARE_ENV during
		// the build. EmDash core migrations run BEFORE the new build serves traffic; emdash migrate reads
		// CLOUDFLARE_API_TOKEN/ACCOUNT_ID from the shell. Not named "deploy": that is a pnpm built-in command.
		scripts: { dev: "astro dev", build: "astro build", preview: "astro preview", check: "astro check", ...versionsDeploy.scripts },
		dependencies: {
			"@astrojs/cloudflare": STACK["@astrojs/cloudflare"],
			"@astrojs/react": STACK["@astrojs/react"],
			"@emdash-cms/cloudflare": STACK["@emdash-cms/cloudflare"],
			"@wp2emdash/forms": "link:./packages/forms",
			...(og ? { "@wp2emdash/og": "link:./packages/og", ...OG_DEPENDENCIES } : {}),
			"@wp2emdash/seo": "link:./packages/seo",
			"@wp2emdash/consent": "link:./packages/consent",
			"@wp2emdash/motion": "link:./packages/motion",
			...(health ? { "@wp2emdash/health": "link:./packages/health" } : {}),
			...(backups ? { "@wp2emdash/backups": "link:./packages/backups" } : {}),
			...(mediaAssistant ? { "@wp2emdash/media": "link:./packages/media" } : {}),
			...(changeRequests ? { "@wp2emdash/change-requests": "link:./packages/change-requests" } : {}),
			...(commentsImport ? { "@wp2emdash/comments": "link:./packages/comments" } : {}),
			...Object.fromEntries(config.sandboxedPlugins.map((sp) => [sp.package, sp.version])),
			astro: STACK.astro,
			emdash: STACK.emdash,
			react: STACK.react,
			"react-dom": STACK["react-dom"],
		},
		devDependencies: { "@astrojs/check": STACK["@astrojs/check"], "@cloudflare/workers-types": STACK["@cloudflare/workers-types"], typescript: STACK.typescript, wrangler: STACK.wrangler, ...(changeRequests ? { "@types/react": "19.2.18" } : {}) }, // @types/react: the change-requests upload page is a React admin page (astro check needs its types)
	});
	// Which kit built this project (kit version, build time, package versions): read by `wp2emdash fleet`.
	writeBuildMarker(project);
	writePerfFiles(project, config.performance);
	const vdFile = join(project, "scripts", "versions-deploy.mjs");
	if (versionsDeploy.file) {
		mkdirSync(join(project, "scripts"), { recursive: true });
		writeFileSync(vdFile, versionsDeploy.file);
	} else rmSync(vdFile, { force: true });
	for (const [fileName, made] of [["deploy-production.mjs", deployProduction], ["deploy-staging.mjs", deployStaging], ["ci-deploy-production.mjs", ciDeployProduction]] as const) {
		const f = join(project, "scripts", fileName);
		if (made.file) {
			mkdirSync(join(project, "scripts"), { recursive: true });
			writeFileSync(f, made.file);
		} else rmSync(f, { force: true });
	}
	// Password-protected pages never get a route-cache rule (the page itself refuses every cache: utils/access.ts).
	const pagePaths = pages.flatMap((p) => (p.source.status === "publish" && !p.access && p.route?.path ? [p.route.path] : []));
	// Sign-in sessions: R2 once every environment has its bucket (provision), else KV as before (src/scaffold/sessions.ts).
	const builtEnvs = envs.staging ? (["staging", "production"] as const) : (["production"] as const);
	const sessions = sessionStore(config.sessions, cf, [...builtEnvs]);
	const sess = astroSessions(sessions.store, config.sessions.days);
	const contentTags = [...(blogPlan ? ["posts"] : []), ...(cptPlan?.collections ?? []).map((c) => c.slug)];
	const ap = astroPerf(config.performance, pagePaths, imageHosts([siteConfig.productionUrl, cf.staging?.worker?.url, (cf.production as { worker?: { url?: string } } | undefined)?.worker?.url]), contentTags);
	write(
		join(project, "astro.config.mjs"),
		`// Generated by wp2emdash scaffold. Runtime: workerd (V8) with nodejs_compat; build: Node ${STACK.node}.
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig${sessions.store === "r2" ? ", sessionDrivers" : ""} } from "astro/config";
import emdash from "emdash/astro";${ap.imports}${config.forms.outbox ? '\nimport { formsPlugin } from "@wp2emdash/forms";' : ""}${og ? '\nimport { ogPlugin } from "@wp2emdash/og";' : ""}${seoPanel ? '\nimport { seoPlugin } from "@wp2emdash/seo";' : ""}${health ? '\nimport { healthPlugin } from "@wp2emdash/health";' : ""}${consent ? '\nimport { consentPlugin } from "@wp2emdash/consent";' : ""}${backups ? '\nimport { backupsPlugin } from "@wp2emdash/backups";' : ""}${mediaAssistant ? '\nimport { mediaPlugin } from "@wp2emdash/media";' : ""}${changeRequests ? '\nimport { changeRequestsPlugin } from "@wp2emdash/change-requests";' : ""}${motionPanel ? '\nimport { motionPlugin } from "@wp2emdash/motion";' : ""}${commentsImport ? '\nimport { commentsPlugin } from "@wp2emdash/comments";' : ""}${sandboxed.length ? `\nimport { sandbox } from "@emdash-cms/cloudflare";\n${sandboxed.map((sp, i) => `import sandboxed${i} from ${JSON.stringify(sp.package)};`).join("\n")}\n\n// Sandboxed plugins (reviewed, pinned in kit.config.ts), per environment: the build picks the environment (CLOUDFLARE_ENV).\nconst buildEnv = process.env.CLOUDFLARE_ENV || "production";\nconst sandboxedHere = [${sandboxed.map((sp, i) => `[sandboxed${i}, ${JSON.stringify(sp.environments)}]`).join(", ")}].filter(([, envs]) => envs.includes(buildEnv)).map(([p]) => p);` : ""}

export default defineConfig({
	site: ${JSON.stringify(siteConfig.productionUrl)},
	output: "server",
	// "ignore": EmDash's own routes (/_emdash/…) must match without a slash. The site's URL style
	// (${trailing}) is enforced for page paths in src/middleware.ts via site.config.json.
	trailingSlash: "ignore",
	adapter: ${sess.adapter},
${sess.options}${ap.options}	integrations: [
		react(),
		emdash({
			database: d1({ binding: "DB", session: "auto", coalesce: true }),
			storage: r2({ binding: "MEDIA" }),
			mcp: false,${config.forms.outbox || og || seoPanel || health || consent || backups || mediaAssistant || changeRequests || motionPanel || commentsImport ? `
			// Admin plugins: Form messages (form outbox, admins only — @wp2emdash/forms), Sharing images (@wp2emdash/og),
			// SEO & Analytics (@wp2emdash/seo): editor panel, dashboard, tracking codes, conversion events, Visits;
			// Site health (@wp2emdash/health, admins only): scheduled checks, alerts, monthly report.
			// Privacy & consent (@wp2emdash/consent, admins only): cookie banner mode, wording, consent log;
			// Backups (@wp2emdash/backups, admins only): nightly backups to R2, downloads, restore with a preview.
			// Media (@wp2emdash/media, editors and admins): media health, optimize, alt text suggestions, media trash.
			// Change requests (@wp2emdash/change-requests, editors and admins): ask the agency for changes, follow the status.${motionPanel ? "\n\t\t\t// Motion (@wp2emdash/motion, admins only): preloader, page transitions, entrances, extras — all off until switched on." : ""}${commentsImport ? "\n\t\t\t// WordPress comments import (@wp2emdash/comments, admins and admin API tokens): the load phase's import route." : ""}
			plugins: [${[config.forms.outbox ? `formsPlugin(${forms.length ? JSON.stringify({ forms: forms.map((f) => pluginForm({ ...f, sensitive: f.sensitive || config.sensitiveData })) }) : ""})` : "", og ? `ogPlugin(${JSON.stringify(og)})` : "", seoPanel ? `seoPlugin(${JSON.stringify(seoPanel)})` : "", health ? `healthPlugin(${JSON.stringify(health)})` : "", consent ? `consentPlugin(${JSON.stringify(consent.options)})` : "", backups ? `backupsPlugin(${JSON.stringify(backups)})` : "", mediaAssistant ? `mediaPlugin(${JSON.stringify(mediaAssistant)})` : "", changeRequests ? `changeRequestsPlugin(${JSON.stringify(changeRequests)})` : "", motionPanel ? `motionPlugin(${JSON.stringify(motionPanel)})` : "", commentsImport ? "commentsPlugin()" : ""].filter(Boolean).join(", ")}],` : ""}${sandboxed.length ? `
			// Only the reviewed plugins above: no installs from the public registry through the admin.
			...(sandboxedHere.length ? { sandboxed: sandboxedHere, sandboxRunner: sandbox(), registry: false } : {}),` : ""}
		}),
	],
	devToolbar: { enabled: false },
	// Never inline a script or asset into the HTML: the public CSP allows script files only, so an inlined component
	// script (Astro inlines those under 4 KB) would be blocked. Every script stays a file under /_astro/.
	vite: { build: { assetsInlineLimit: 0 } },
});
`,
	);
	const sessionsDue = sessions.missing.filter((e) => cf[e]?.d1?.id);
	if (sessionsDue.length) reporter.emit({ type: "log", level: "warn", message: `sign-in sessions stay on Workers KV (random admin logouts) until every environment has its sessions bucket: run ${sessionsDue.map((e) => `\`wp2emdash provision ${config.slug}${e === "staging" ? " staging" : ""}\``).join(" and ")}, then scaffold again (the switch signs everyone out once)` });
	for (const e of builtEnvs) if (sessions.store === "kv" && cf[e]?.d1?.id && !cf[e]?.session?.id) reporter.emit({ type: "log", level: "warn", message: `${e}: no SESSION namespace recorded in cloudflare.json; run \`wp2emdash provision ${config.slug} ${e}\` so the first deploy does not auto-provision it` });
	if (config.forms.outbox && config.forms.crm !== false && !config.sensitiveData && forms.length) reporter.emit({ type: "log", level: "info", message: `CRM sync available in Form messages → Settings → CRM & mailing lists (${config.forms.crm?.providers.length ? `pre-selected: ${config.forms.crm.providers.join(", ")}` : "off until an admin turns a provider on"}); each provider needs its Worker secret: npx wrangler secret put BREVO_API_KEY | HUBSPOT_TOKEN | MAILCHIMP_API_KEY` });
	if (config.forms.outbox && config.forms.chat !== false && forms.length) reporter.emit({ type: "log", level: "info", message: `chat notifications available in Form messages → Settings (off until an admin turns a channel on${config.sensitiveData ? "; sensitiveData: notification only" : ""}); each channel needs its Worker secret: npx wrangler secret put TELEGRAM_BOT_TOKEN | SLACK_WEBHOOK_URL | CHAT_WEBHOOK_URL` });
	if (!envs.staging && !config.forms.turnstileSiteKey && forms.length) reporter.emit({ type: "log", level: "warn", message: `single environment: production forms refuse messages until forms.turnstileSiteKey is set (one Turnstile widget for ${new URL(siteConfig.productionUrl).host} and the account's workers.dev subdomain) and its secret is put (wrangler secret put TURNSTILE_SECRET_KEY)` });
	write(join(project, "wrangler.jsonc"), wranglerJsonc({ config, workerName, compatibilityDate: today, cf, staging: envs.staging, sandboxedEnvs: sandboxed.map((sp) => sp.environments), seoPanel: !!seoPanel, health: !!health, backups: !!backups, restoreDrill: !!backups?.restoreDrill, media: !!mediaAssistant, ai: workerNeedsAi(mediaAssistant, !!seoPanel, config.sensitiveData), productionHost: new URL(siteConfig.productionUrl).host, perf: config.performance, live: !!cf.production?.live, keepWorkersDev: config.target.keepWorkersDev, sessions: sessions.store }));
	// Local dev: Turnstile's always-pass test keys so forms work under `astro dev` (kept if the developer edited the file).
	const devVars = join(project, ".dev.vars");
	if (!existsSync(devVars)) write(devVars, "# Local only (gitignored). Turnstile always-pass test keys; add EMAIL_API_KEY and FORM_FROM to test real delivery.\nTURNSTILE_SITE_KEY=1x00000000000000000000AA\nTURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA\n");
	if (formUploads) {
		const dv = readFileSync(devVars, "utf8");
		if (!/^FORM_FILE_SECRET=/m.test(dv)) write(devVars, `${dv}${dv.endsWith("\n") ? "" : "\n"}FORM_FILE_SECRET=${randomBytes(24).toString("hex")}\n`);
	}
	// Client repository: README, docs, CI, .env.example.
	const used = new Set([...pages, ...posts, ...entries, ...partials, ...popups].flatMap((d) => d.sections.map((s) => `section_${s.type}`)));
	const keptDocs = writeClientRepo(
		project,
		clientRepoFiles({
			name: config.name,
			slug: config.slug,
			sourceUrl: config.source.url,
			productionUrl: siteConfig.productionUrl,
			workerName,
			staging: envs.staging,
			...(cf.production?.worker?.url ? { workersDevUrl: cf.production.worker.url } : {}),
			ciDeploy: config.target.ciDeploy,
			testTo: config.email.stagingTo,
			...(envs.staging && cf.staging?.worker?.url ? { stagingUrl: cf.staging.worker.url } : {}),
			...(cf.staging?.d1?.fingerprint ? { stagingFingerprint: cf.staging.d1.fingerprint } : {}),
			...(cf.production?.d1?.fingerprint ? { productionFingerprint: cf.production.d1.fingerprint } : {}),
			// Live = traffic switched (cutover records production.live); resources alone do not make the site live.
			productionReady: !!cf.production?.live,
			// The sections the site uses; shop sites also list the shop sections an editor can add (the product grid).
			sections: siteBlockTypes.filter((b) => used.has(b.slug) || SHOP_BLOCK_TYPES.includes(b)).map((b) => ({ slug: b.slug, label: b.label, description: b.description ?? "" })),
			forms: forms.map((f) => ({ id: f.id, title: f.title, fields: f.fields.map((x) => x.label), withheld: f.withheld ?? [] })),
			...(formUploads ? { formUploads: config.forms.uploads ? config.forms.uploads.days : 30 } : {}),
			...(protectedDocs.length ? { protectedPages: protectedDocs.length } : {}),
			...(forms.some((f) => f.steps?.length || f.fields.some((x) => x.showIf)) ? { formLogic: true } : {}),
			email: { provider: config.email.provider, ...(config.email.from ? { from: config.email.from } : {}), to: config.email.to },
			turnstileProduction: !!config.forms.turnstileSiteKey,
			...(config.forms.outbox ? { outbox: { days: config.forms.outbox.days, hold: config.forms.outbox.hold, keepSent: config.forms.outbox.keepSent } } : {}),
			...(config.forms.outbox && config.forms.chat !== false && forms.length ? { formChat: true } : {}),
			...(config.forms.outbox && config.forms.crm !== false && !config.sensitiveData && forms.length ? { formCrm: { providers: config.forms.crm?.providers ?? [], brevoEmailKey: config.email.provider === "brevo" } } : {}),
			...(hasAnalytics && analytics ? { analytics } : {}),
			...(seoPanel?.analytics ? { analyticsAdmin: true } : {}),
			...(og ? { ogCards: true } : {}),
			...(seoPanel ? { seoPanel: true } : {}),
			...(config.performance.routeCache ? { routeCache: true } : {}),
			...(health ? { health: { alertsTo: health.alertsTo, reportTo: health.reportTo, footer: health.brand.footer } } : {}),
			...(consent ? { consent: { mode: consent.mode, ...(consent.options.keptTools ? { keptTools: consent.options.keptTools } : {}) } } : {}),
			...(backups ? { backups: { alertsTo: backups.alertsTo, daily: backups.retention?.daily ?? 30, monthly: backups.retention?.monthly ?? 12, offsite: !!backups.offsite, ...(backups.database ? { database: backups.database } : {}), ...(backups.restoreDrill ? { restoreTestDays: backups.restoreDrill.everyDays ?? 30 } : {}) } } : {}),
			...(mediaAssistant ? { media: { aiAlt: mediaAssistant.aiAlt, autoOptimize: !!mediaAssistant.autoOptimize, maxDimension: mediaAssistant.limits?.maxDimension ?? 2500 } } : {}),
			...(changeRequests ? { changeRequests: { retentionMonths: changeRequests.retentionMonths ?? 12, webhook: !!changeRequests.webhook } } : {}),
			...(motionPanel ? { motion: { siteEntrance: motionPanel.siteEntrance } } : {}),
			sensitiveData: config.sensitiveData,
			...(blogPlan ? { blog: { index: blogPlan.index, archives: blogPlan.taxonomies.map((t) => ({ label: t.label, base: t.base })), ...(blogPlan.bylines.length ? { authorBase: blogPlan.authorBase } : {}), feedFull: blogPlan.feed.full } } : {}),
			...(cptPlan?.collections.length ? { collections: cptPlan.collections.map((c) => ({ label: c.label, labelSingular: c.labelSingular, slug: c.slug, ...(c.archive && c.routable ? { archive: c.archive } : {}), ...(c.base && c.routable ? { base: c.base } : {}), fields: c.fields.map((f) => ({ label: f.label, type: f.type })), hierarchical: c.hierarchical, taxonomies: c.taxonomies.map((t) => t.label), ...(c.shop ? { shop: { checkout: c.shop.checkout, ...(c.shop.contactPath ? { contactPath: c.shop.contactPath } : {}) } } : {}) })) } : {}),
			// Team invites: counts per role only (ir/users.json); names and addresses stay in sites/<slug>/users/.
			...(() => {
				const u = readJson<{ invite?: Record<string, number> }>(join(ir, "users.json"));
				return u?.invite && Object.keys(u.invite).length ? { invites: u.invite } : {};
			})(),
			...(commentsSite && commentsFile ? { comments: { collections: commentsFile.collections.map((c) => ({ slug: c.slug, form: c.form, moderation: c.moderation, closedAfterDays: c.closedAfterDays, approved: commentsFile.migrate ? c.approved : 0 })), turnstile: !!config.forms.turnstileSiteKey } } : {}),
			stack: { node: STACK.node, astro: STACK.astro, emdash: STACK.emdash, wrangler: STACK.wrangler },
		}),
	);
	if (keptDocs.length) reporter.emit({ type: "log", level: "info", message: `Client repo files taken over by hand, left as they are: ${keptDocs.join(", ")}` });
	reporter.emit({ type: "step:end", step: "Generate project", ok: true, detail: `${pages.length} pages, ${forms.length} forms, panel ${motion.panel}` });

	// ── Static checks ──────────────────────────────────────────────────────────
	const usedTypes = new Set([...pages, ...posts, ...entries, ...partials, ...popups].flatMap((d) => d.sections.map((s) => `section_${s.type}`)));
	const componentSrc = readFileSync(join(project, "src", "components", "Sections.astro"), "utf8");
	const missingComponents = [...usedTypes].filter((t) => !siteBlockTypes.some((b) => b.slug === t) || !componentSrc.includes(`${t}:`));
	check("section-components", "Every section type used by the IR has a block type and a component", missingComponents.length === 0, missingComponents.join(", ") || `${usedTypes.size} types used`);
	const formIds = new Set(forms.map((f) => f.id));
	const missingForms = [...pages, ...posts, ...entries, ...partials, ...popups].flatMap((d) => d.sections.flatMap((s) => (s.type === "form" && !formIds.has(`${s.fields.formRef.provider}-${s.fields.formRef.id}`) ? [`${d.source.slug}: ${s.fields.formRef.provider}#${s.fields.formRef.id}`] : [])));
	const formWarnings = forms.flatMap((f) => f.warnings.map((w) => `${f.id}: ${w}`));
	check("forms", "Every form section has a generated form definition", missingForms.length === 0 && formWarnings.length === 0, [...missingForms, ...formWarnings].join("; ") || `${forms.length} form(s)`);
	const brandRemote = Object.entries(brand).filter(([, v]) => v && /^https?:/.test(v)).map(([k]) => k);
	check("brand-assets", "Logo and favicon copied into the project", !!brand.logo && brandRemote.length === 0, brandRemote.length ? `still remote: ${brandRemote.join(", ")}` : brand.logo ? "logo, favicon in public/brand" : "no logo captured");

	if (!opts.install) return checks;

	// ── Install, validate seed, build, measure ─────────────────────────────────
	reporter.emit({ type: "step:start", step: "Install dependencies" });
	const inst = await run("pnpm", ["install", "--prefer-offline", "--no-frozen-lockfile"], project, (l) => reporter.emit({ type: "step:progress", step: "Install dependencies", done: 0, item: l }));
	reporter.emit({ type: "step:end", step: "Install dependencies", ok: inst.code === 0 });
	check("install", "Dependencies install", inst.code === 0, inst.code === 0 ? `astro ${STACK.astro}, emdash ${STACK.emdash}` : inst.out.split("\n").slice(-6).join(" "));
	if (inst.code !== 0) return checks;
	// The pinned runtime may not know a week-back date yet (src/scaffold/compat-date.ts).
	const capped = capProjectCompatibilityDate(project);
	if (capped) reporter.emit({ type: "log", level: "info", message: `compatibility_date ${capped.from} → ${capped.to} (newest date the installed Workers runtime supports)` });

	const val =await run("node", ["--input-type=module", "-e", `import { validateSeed } from "emdash/seed"; import { readFileSync } from "node:fs"; const r = validateSeed(JSON.parse(readFileSync("seed/seed.json","utf8"))); console.log(JSON.stringify(r)); process.exit(r.valid ? 0 : 1);`], project, () => {});
	let seedDetail = val.out.trim().split("\n").at(-1) ?? "";
	try {
		const r = JSON.parse(seedDetail) as { errors: string[]; warnings: string[] };
		seedDetail = r.errors.length ? r.errors.slice(0, 5).join("; ") : `valid${r.warnings.length ? `, ${r.warnings.length} warnings` : ""}`;
	} catch {}
	check("seed-valid", "seed.json passes EmDash's validator", val.code === 0, seedDetail);

	// Scripts the public CSP would block (src/scaffold/csp-lint.ts): caught here, not on the live site.
	const astroSources = (function walk(d: string): string[] {
		return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".astro") ? [join(d, e.name)] : []));
	})(join(project, "src")).map((p) => ({ path: relative(project, p), text: readFileSync(p, "utf8") }));
	const cspProblems = lintInlineScripts(astroSources, existsSync(join(project, "astro.config.mjs")) ? readFileSync(join(project, "astro.config.mjs"), "utf8") : "");
	check("csp-inline", "No inline script the Content-Security-Policy would block", cspProblems.length === 0, cspProblems.slice(0, 4).join(" | ") || `${astroSources.length} components checked`);

	if (!opts.build) return checks;
	// Type-check the project as its CI does (pnpm check), so starter type errors fail here, not on the client's repo.
	reporter.emit({ type: "step:start", step: "Type-check" });
	const tc = await run("pnpm", ["check"], project, () => {});
	reporter.emit({ type: "step:end", step: "Type-check", ok: tc.code === 0 });
	check("typecheck", "Project type-checks (astro check)", tc.code === 0, tc.code === 0 ? undefined : tc.out.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => / error ts\(/.test(l)).slice(0, 4).join(" | "));
	reporter.emit({ type: "step:start", step: "Build" });
	const build = await run("pnpm", ["build"], project, (l) => reporter.emit({ type: "step:progress", step: "Build", done: 0, item: l }));
	reporter.emit({ type: "step:end", step: "Build", ok: build.code === 0 });
	check("build", "Project builds", build.code === 0, build.code === 0 ? "astro build ok" : build.out.split("\n").filter((l) => /error|Error/.test(l)).slice(0, 4).join(" ") || build.out.slice(-400));
	if (build.code !== 0) return checks;

	const dry = await run("pnpm", ["exec", "wrangler", "deploy", "--dry-run", "--outdir", ".wrangler/dry"], project, () => {});
	const m = /Total Upload:\s*([\d.]+)\s*KiB\s*\/\s*gzip:\s*([\d.]+)\s*KiB/.exec(dry.out);
	const gzipMb = m ? Number(m[2]) / 1024 : Number.NaN;
	check("worker-size", "Worker bundle within the Workers Paid limit (10 MB gzip)", dry.code === 0 && Number.isFinite(gzipMb) && gzipMb < 10, m ? `${(Number(m[1]) / 1024).toFixed(1)} MB raw / ${gzipMb.toFixed(2)} MB gzip` : dry.out.split("\n").slice(-4).join(" "));
	rmSync(join(project, ".wrangler", "dry"), { recursive: true, force: true });
	const distSize = existsSync(join(project, "dist")) ? dirSize(join(project, "dist")) : 0;
	reporter.emit({ type: "log", level: "info", message: `Project: ${project} (dist ${(distSize / 1e6).toFixed(1)} MB). Preview: cd ${project} && pnpm dev` });
	return checks;
}

function dirSize(d: string): number {
	let n = 0;
	for (const e of readdirSync(d, { withFileTypes: true })) n += e.isDirectory() ? dirSize(join(d, e.name)) : statSync(join(d, e.name)).size;
	return n;
}
