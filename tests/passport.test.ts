import { redact } from "../src/security/redact.js";
import { describe, it, expect } from "vitest";
import { mkdtemp, rm, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scan } from "../src/core/scanner.js";
import { config, result } from "../src/schemas/result.js";
import { html, badge, reports } from "../src/reporters/index.js";
import { run } from "../src/runners/process.js";
import { image } from "../src/runners/execution.js";
const policy = {
	mode: "static" as const,
	timeout: 30,
	network: false,
	memoryMiB: 768,
	cpus: 1,
};
const fixture = (n: string) => join("tests/fixtures", n);
describe("passport", () => {
	it.each([
		["python", "Python"],
		["flutter", "Flutter"],
		["monorepo", "Go"],
		["working", "Node"],
	])("inspects %s", async (n, eco) => {
		const r = await scan(fixture(n), policy);
		expect(r.projects.map((p) => p.ecosystem)).toContain(eco);
		expect(r.status).toBe("STATIC INSPECTION");
		expect(r.score).toBeLessThanOrEqual(35);
	});
	it("reports missing scripts and unsupported roots", async () => {
		expect(
			(await scan(fixture("invalid-readme"), policy)).projects[0].mismatches,
		).toContain("npm run absent | Script not found");
		expect((await scan(fixture("unsupported"), policy)).score).toBe(0);
	});
	it.each([
		["working", "VERIFIED"],
		["broken", "FAILED"],
		["missing-test", "PARTIALLY VERIFIED"],
		["missing-dependency", "FAILED"],
		["needs-network", "BLOCKED"],
	])("executes %s", async (n, status) => {
		const r = await scan(fixture(n), { ...policy, mode: "local" });
		expect(r.status).toBe(status);
		expect(r.stages[0].command).toContain("--offline");
	});
	it("validates and renders the saved record", async () => {
		const d = await mkdtemp(join(tmpdir(), "passport-test-"));
		try {
			const r = await scan(fixture("working"), policy);
			r.source = "<img onerror=oops>";
			await reports(d, r, true);
			expect(
				result.parse(
					JSON.parse(
						await readFile(join(d, "forkability-report.json"), "utf8"),
					),
				),
			).toEqual(r);
			expect(html(r)).toContain("&lt;img");
			expect(badge(r)).toContain("Static inspection");
			expect(config.safeParse({ version: 1, unsafe: true }).success).toBe(
				false,
			);
		} finally {
			await rm(d, { recursive: true, force: true });
		}
	});
	it("omits env values, private files and links", async () => {
		const d = await mkdtemp(join(tmpdir(), "passport-env-"));
		try {
			await writeFile(join(d, "package.json"), "{}");
			await writeFile(join(d, ".env.example"), "TOKEN=fixture-private-value");
			if (process.platform !== "win32")
				await symlink(process.execPath, join(d, "README.md"));
			const r = await scan(d, policy);
			expect(JSON.stringify(r)).not.toContain("fixture-private-value");
			expect(r.projects[0].env).toEqual(["TOKEN"]);
		} finally {
			await rm(d, { recursive: true, force: true });
		}
	});
	it("terminates slow commands", async () => {
		expect(
			(await run(process.execPath, ["-e", "setTimeout(()=>{},10000)"], ".", 1))
				.detail,
		).toBe("Time limit exceeded");
	});
	it("redacts sensitive metadata", () => {
		const sample = `ghp_${"a".repeat(30)}`;
		expect(redact(`${sample} token=private`)).toBe(
			"[redacted] token=[redacted]",
		);
	});
	it("does not count sample projects of the tests as projects", async () => {
		const r = await scan(fixture("local-tool"), policy);
		expect(r.projects.map((p) => p.path)).toEqual(["."]);
		expect(
			(await scan("tests/fixtures", policy)).projects.length,
		).toBeGreaterThan(5);
	});
	it("says why nothing was executed", async () => {
		const r = await scan(fixture("monorepo"), { ...policy, mode: "local" });
		expect(r.stages[0].evidence).toContain("Name the folder of one of them");
	});
	it("tracks undocumented environment names", async () =>
		expect(
			(await scan(fixture("missing-env"), policy)).projects[0].missingEnv,
		).toEqual(["SERVICE_URL"]));
	it("records unsuccessful documented commands", async () =>
		expect(
			(await scan(fixture("broken"), { ...policy, mode: "local" })).projects[0]
				.mismatches,
		).toContain("npm run build | Execution failed"));
	const daemon =
		spawnSync("docker", ["info"], { stdio: "ignore", timeout: 5000 }).status ===
		0;
	it.skipIf(!daemon)(
		"runs in Docker",
		async () => {
			expect(
				spawnSync("docker", ["image", "inspect", image], { stdio: "ignore" })
					.status,
			).toBe(0);
			expect(
				(await scan(fixture("working"), { ...policy, mode: "docker" })).status,
			).toBe("VERIFIED");
			// The build calls a tool through node_modules/.bin, as real projects do.
			const tool = await scan(fixture("local-tool"), {
				...policy,
				mode: "docker",
			});
			expect(tool.stages.map((s) => s.status)).toEqual([
				"PASSED",
				"PASSED",
				"PASSED",
			]);
			const full = await scan(fixture("fills-workspace"), {
				...policy,
				mode: "docker",
				memoryMiB: 128,
			});
			expect(full.stages[0].status).toBe("BLOCKED");
			expect(full.stages[0].evidence).toContain("128 MiB");
			expect(full.stages[0].failure).toBe("resource_limit");
		},
		90000,
	);
	it.skipIf(daemon)("reports an unavailable daemon", async () => {
		expect(
			(await scan(fixture("working"), { ...policy, mode: "docker" })).status,
		).toBe("BLOCKED");
	});
});
