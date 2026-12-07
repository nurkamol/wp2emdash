import { describe, expect, it } from "vitest";
import { clampCompatibilityDate, newestRuntimeDate } from "../src/scaffold/compat-date.js";

describe("compatibility date cap", () => {
	it("takes the oldest installed workerd as the limit", () => {
		expect(newestRuntimeDate(["miniflare@5.20261116.0-beta", "workerd@1.20261123.1", "workerd@1.20261116.0", "ws@8.18.0"])).toBe("2026-11-16");
		expect(newestRuntimeDate(["astro@7.4.12"])).toBeUndefined();
	});
	it("lowers a date the runtime does not know yet, and leaves an older one alone", () => {
		const w = `{\n\t"name": "x",\n\t"compatibility_date": "2026-11-30",\n}`;
		expect(clampCompatibilityDate(w, "2026-11-23")).toEqual({ text: w.replace("2026-11-30", "2026-11-23"), from: "2026-11-30" });
		expect(clampCompatibilityDate(w, "2026-12-01")).toEqual({ text: w });
	});
});
