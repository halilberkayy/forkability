import { redact } from "../src/security/redact.js";
import { describe, it, expect } from "vitest";
import {
	cp,
	mkdtemp,
	rm,
	readFile,
	symlink,
	writeFile,
} from "node:fs/promises";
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
	const range = (specifier: string) => `---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}
    packageManagerDependencies:
      pnpm:
        specifier: ${specifier}
        version: 11.29.0
`;
	const engine = (version: string) => ({
		devEngines: { packageManager: { name: "pnpm", version } },
	});
	it.each([
		["exact", { packageManager: "pnpm@9.15.9+sha512.abc" }, "", "9.15.9"],
		["undeclared", {}, "lockfileVersion: '9.0'\r\n", "10.34.9"],
		["undeclared, old lockfile", {}, "lockfileVersion: '6.0'\n", undefined],
		["too old", { packageManager: "pnpm@8.15.9" }, "", undefined],
		["not a version", { packageManager: "pnpm@file:../x" }, "", undefined],
		["range", engine("^12.1.0"), "lockfileVersion: '9.0'\n", "^12.1.0"],
		["locked range", engine(">=11"), range("'>=11'"), "11.29.0"],
		["outdated locked range", engine("^12.0.0"), range("^11.0.0"), "^12.0.0"],
		["open range", engine(">=11"), "lockfileVersion: '9.0'\n", undefined],
	])("selects pnpm: %s", async (_, pkg, lock, expected) => {
		const dir = await mkdtemp(join(tmpdir(), "fk-pnpm-"));
		try {
			await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
			await writeFile(join(dir, "pnpm-lock.yaml"), lock);
			const r = await scan(dir, policy);
			expect(r.projects[0].managerVersion).toBe(expected);
			if (!expected)
				expect(
					(await scan(dir, { ...policy, mode: "local" })).stages[0].evidence,
				).toContain("pnpm 9 to 12");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
	it.skipIf(!daemon).each(["9.15.9", "10.34.9", "11.29.0", "12.26.0"])(
		"runs pnpm %s in Docker and keeps it out of the project's reach",
		async (version) => {
			const dir = await mkdtemp(join(tmpdir(), "fk-pnpm-"));
			const docker = {
				...policy,
				mode: "docker" as const,
				network: true,
				timeout: 120,
				memoryMiB: 2048,
			};
			try {
				// pnpm 12 also wants its own version in the lockfile.
				const name = version.startsWith("12.") ? "pnpm-12" : "pnpm";
				await cp(fixture(name), dir, { recursive: true });
				const manifest = join(dir, "package.json");
				const text = (await readFile(manifest, "utf8")).replace(
					"pnpm@10.34.9",
					`pnpm@${version}`,
				);
				await writeFile(manifest, text);
				const ok = await scan(dir, docker);
				expect(ok.stages.map((s) => s.status)).toEqual([
					"PASSED",
					"PASSED",
					"PASSED",
				]);
				expect(ok.stages[0].evidence).toBe(`Exit 0 | pnpm ${version}`);
				await writeFile(
					manifest,
					text
						.replace("semver 1.2.3", "touch /pnpm/node_modules/pnpm/x")
						.replace("node --test", "node -e 'fetch(`https://1.1.1.1`)'"),
				);
				const hostile = await scan(dir, docker);
				expect(hostile.stages.map((s) => s.status)).toEqual([
					"PASSED",
					"FAILED",
					"FAILED",
				]);
				expect(hostile.stages[1].excerpt).toContain("Permission denied");
				expect(hostile.stages[2].excerpt).toContain("fetch failed");
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
		300000,
	);
	it.skipIf(daemon)("reports an unavailable daemon", async () => {
		expect(
			(await scan(fixture("working"), { ...policy, mode: "docker" })).status,
		).toBe("BLOCKED");
	});
});
