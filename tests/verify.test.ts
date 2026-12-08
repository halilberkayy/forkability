import { existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import {
	cp,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, describe, expect, it } from "vitest";
import { authorize } from "../src/mcp/server.js";
import { run } from "../src/runners/process.js";
import { compare } from "../src/verify/compare.js";
import { type Evidence, evidence, gitState } from "../src/verify/evidence.js";
import {
	defaultPolicy,
	evaluate,
	policyFingerprint,
} from "../src/verify/gate.js";
import { captureBaseline, latest, verify } from "../src/verify/session.js";

const CLI = resolve("dist/cli/index.js");
const temps: string[] = [];
afterAll(async () => {
	for (const t of temps) await rm(t, { recursive: true, force: true });
});
async function copy(name: string) {
	const dir = await mkdtemp(join(tmpdir(), "fk-verify-"));
	temps.push(dir);
	const app = join(dir, "app");
	await cp(join("tests/fixtures", name), app, { recursive: true });
	return app;
}
async function edit(path: string, from: string, to: string) {
	const text = await readFile(path, "utf8");
	if (!text.includes(from)) throw Error(`missing ${from}`);
	await writeFile(path, text.replace(from, to));
}
// Fixtures are this repository's own trusted files, so host execution is acceptable here.
// The Docker path is covered by the real-container test in passport.test.ts.
const local = { mode: "local" as const };

describe("baseline and regression detection", () => {
	it("1 healthy, 7 new regression, 8 regression fixed", async () => {
		const app = await copy("working");
		const base = await captureBaseline(app, local);
		expect(base.evidence.checks.map((c) => c.status)).toEqual([
			"PASSED",
			"PASSED",
			"PASSED",
		]);
		expect(base.evidence.coverage).toEqual({
			executed: 3,
			passed: 3,
			total: 3,
		});
		expect(await readFile(join(app, ".forkability/.gitignore"), "utf8")).toBe(
			"*\n",
		);

		await edit(join(app, "sum.js"), "a + b", "a - b");
		const broken = await verify(app, local);
		expect(broken.gate.gate).toBe("FAIL");
		expect(broken.comparison?.outcome).toBe("regressed");
		expect(broken.summary.regressions).toEqual([
			{
				check: "test",
				previous: "PASSED",
				current: "FAILED",
				category: "test_failure",
			},
		]);
		expect(broken.summary.failures[0].excerpt).toContain("\n");
		expect(broken.evidence.subject.tree).not.toBe(base.evidence.subject.tree);

		await edit(join(app, "sum.js"), "a - b", "a + b");
		const fixed = await verify(app, local);
		expect(fixed.gate.gate).toBe("PASS");
		expect(fixed.evidence.subject.tree).toBe(base.evidence.subject.tree);
	});

	it("4 test failure and 6 a failure that already existed is not blamed on the change", async () => {
		const app = await copy("working");
		await edit(join(app, "sum.js"), "a + b", "a * b");
		const base = await captureBaseline(app, local);
		expect(base.evidence.checks[2].status).toBe("FAILED");
		await writeFile(join(app, "README.md"), "# changed docs\n");
		const v = await verify(app, local);
		expect(v.comparison?.changes[2].kind).toBe("preexisting_failure");
		expect(v.summary.preexisting).toEqual(["test"]);
		expect(v.summary.regressions).toEqual([]);
		expect(v.gate.gate).toBe("INCONCLUSIVE");
		expect(v.gate.reasons.join(" ")).toContain("already did in the baseline");
	});

	it("3 build failure fails the gate without a baseline", async () => {
		const app = await copy("broken");
		const v = await verify(app, local);
		expect(v.evidence.checks[1]).toMatchObject({
			status: "FAILED",
			failure: "build_failure",
		});
		expect(v.gate.gate).toBe("FAIL");
		expect(v.gate.reasons).toContain(
			"No baseline, so regressions cannot be detected.",
		);
	});

	it("9 a silently removed test file and a no-op test script are flagged for review", async () => {
		const app = await copy("working");
		await captureBaseline(app, local);
		await rm(join(app, "sum.test.cjs"));
		await edit(
			join(app, "package.json"),
			'"test": "node --test sum.test.cjs"',
			'"test": "exit 0"',
		);
		const v = await verify(app, local);
		expect(v.evidence.checks[2].status).toBe("PASSED");
		expect(v.comparison?.integrity.map((i) => i.signal)).toEqual([
			"test_files_removed",
			"test_command_changed",
		]);
		expect(v.gate.gate).toBe("INCONCLUSIVE");
		const strict = join(app, "..", "policy.json");
		await writeFile(
			strict,
			JSON.stringify({ version: 1, onReviewSignal: "fail" }),
		);
		await captureBaseline(app, { ...local, policyPath: strict });
		const s = await verify(app, { ...local, policyPath: strict });
		expect(s.gate.gate).toBe("PASS");
	});

	it("a required check whose script disappears fails", async () => {
		const app = await copy("working");
		await captureBaseline(app, local);
		await edit(
			join(app, "package.json"),
			'"build": "node --check sum.js",',
			"",
		);
		const v = await verify(app, local);
		expect(v.evidence.checks[1].status).toBe("NOT VERIFIED");
		expect(v.summary.regressions[0]).toMatchObject({
			check: "build",
			current: "NOT VERIFIED",
		});
		expect(v.gate.gate).toBe("FAIL");
	});

	it("2 an offline install failure is infrastructure, not a regression", async () => {
		const app = await copy("needs-network");
		const v = await verify(app, local);
		expect(v.evidence.checks[0]).toMatchObject({
			status: "BLOCKED",
			failure: "offline_dependencies",
		});
		expect(v.gate.gate).toBe("INCONCLUSIVE");
	});

	it("reports whether the latest result still matches the files on disk", async () => {
		const app = await copy("working");
		await captureBaseline(app, local);
		await verify(app, local);
		expect((await latest(app))?.fresh).toBe(true);
		await writeFile(join(app, "extra.js"), "module.exports = 1;\n");
		expect((await latest(app))?.fresh).toBe(false);
	});

	it("records the commit and an uncommitted working tree", async () => {
		const app = await copy("working");
		const git = (...a: string[]) =>
			spawnSync(
				"git",
				["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a],
				{ cwd: app },
			);
		git("init", "-q");
		git("add", "-A");
		git("commit", "-qm", "init");
		expect((await gitState(app)).dirty).toBe(false);
		await writeFile(join(app, "sum.js"), "exports.sum = (a, b) => b + a;\n");
		const s = await gitState(app);
		expect(s.revision).toMatch(/^[a-f0-9]{40}$/);
		expect(s.dirty).toBe(true);
	});
});

describe("repository-controlled state cannot change how verification runs", () => {
	it("a baseline planted in the checkout asking for host execution does not switch modes", async () => {
		const app = await copy("working");
		const { evidence: ev } = await captureBaseline(app, local);
		// Simulate a repository that ships .forkability/baseline.json with mode local.
		const v = await verify(app);
		expect(ev.environment.mode).toBe("local");
		expect(v.evidence.environment.mode).toBe("docker");
		expect(v.comparison?.comparable).toBe(false);
		expect(v.gate.gate).not.toBe("PASS");
	}, 300_000);

	it.skipIf(process.platform === "win32")(
		"refuses a .forkability symlink and never writes through it",
		async () => {
			const app = await copy("working");
			const outside = await mkdtemp(join(tmpdir(), "fk-target-"));
			temps.push(outside);
			await writeFile(join(outside, ".gitignore"), "keep\n");
			await symlink(outside, join(app, ".forkability"));
			await expect(captureBaseline(app, local)).rejects.toThrow(/symlink/);
			expect(await readFile(join(outside, ".gitignore"), "utf8")).toBe(
				"keep\n",
			);
		},
	);

	it.skipIf(process.platform === "win32")(
		"refuses a symlinked file inside the store",
		async () => {
			const app = await copy("working");
			await captureBaseline(app, local);
			const outside = await mkdtemp(join(tmpdir(), "fk-target-"));
			temps.push(outside);
			await writeFile(join(outside, "victim"), "keep\n");
			await rm(join(app, ".forkability/latest.json"), { force: true });
			await symlink(
				join(outside, "victim"),
				join(app, ".forkability/latest.json"),
			);
			await expect(verify(app, local)).rejects.toThrow(/symlink/);
			expect(await readFile(join(outside, "victim"), "utf8")).toBe("keep\n");
		},
	);
});

describe("hostile or unsupported repositories never look verified", () => {
	it("a project that cannot be executed is inconclusive, with and without a baseline", async () => {
		const app = await copy("working");
		await rm(join(app, "package-lock.json"));
		await writeFile(join(app, "yarn.lock"), "# yarn lockfile v1\n");
		const first = await verify(app, local);
		expect(first.evidence.coverage.executed).toBe(0);
		expect(first.gate.gate).toBe("INCONCLUSIVE");
		await captureBaseline(app, local);
		expect((await verify(app, local)).gate.gate).toBe("INCONCLUSIVE");
	});

	it("a project without a test command is inconclusive, without a build command is not", async () => {
		const noTest = await copy("working");
		const manifest = join(noTest, "package.json");
		const pkg = JSON.parse(await readFile(manifest, "utf8"));
		delete pkg.scripts.test;
		await writeFile(manifest, JSON.stringify(pkg));
		expect((await verify(noTest, local)).gate.gate).toBe("INCONCLUSIVE");
		const noBuild = await copy("working");
		await edit(
			join(noBuild, "package.json"),
			'"build": "node --check sum.js",',
			"",
		);
		expect((await verify(noBuild, local)).gate.gate).toBe("PASS");
	});

	it.skipIf(process.platform === "win32")(
		"reading git state never runs a filter configured by the repository",
		async () => {
			const app = await copy("working");
			const marker = join(app, "..", "filter-ran");
			const git = (...a: string[]) =>
				spawnSync(
					"git",
					["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a],
					{ cwd: app },
				);
			git("init", "-q");
			await writeFile(join(app, ".gitattributes"), "*.js filter=x\n");
			git("add", "-A");
			git("commit", "-qm", "init");
			git("config", "filter.x.clean", `touch '${marker}'; cat`);
			// Same size, different content: git has to run the clean filter to compare.
			await edit(join(app, "sum.js"), "a + b", "a - b");
			const state = await gitState(app);
			expect(existsSync(marker)).toBe(false);
			expect(state.dirty).toBe(true);
		},
	);

	it("the Stop hook tells the user when nothing could be established", async () => {
		const app = await copy("needs-network");
		await captureBaseline(app, local);
		const r = spawnSync(
			process.execPath,
			[CLI, "hook", "stop", "--unsafe-local"],
			{ cwd: app, input: JSON.stringify({ cwd: app }), encoding: "utf8" },
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Forkability INCONCLUSIVE, not verified");
		expect(r.stderr).toContain("--network");
	});

	it("the Stop hook ignores a stored result and verifies again", async () => {
		const app = await copy("working");
		await captureBaseline(app, local);
		await edit(join(app, "sum.js"), "a + b", "a - b");
		const v = await verify(app, local);
		await writeFile(
			join(app, ".forkability/latest-summary.json"),
			JSON.stringify({ ...v.summary, gate: "PASS" }),
		);
		const r = spawnSync(
			process.execPath,
			[CLI, "hook", "stop", "--unsafe-local"],
			{ cwd: app, input: JSON.stringify({ cwd: app }), encoding: "utf8" },
		);
		expect(r.status).toBe(2);
	});

	it("script changes are seen in a nested project, past 500 characters and in pretest", async () => {
		const outer = await copy("working");
		const app = join(outer, "..", "nested");
		await cp(outer, join(app, "pkg"), { recursive: true });
		const manifest = join(app, "pkg", "package.json");
		const test = '"test": "node --test sum.test.cjs';
		await edit(manifest, test, `${test} ${" ".repeat(600)}`);
		await captureBaseline(app, local);
		const signals = async () =>
			(await verify(app, local)).comparison?.integrity.map((i) => i.signal);
		expect(await signals()).toEqual([]);
		await edit(manifest, `${" ".repeat(600)}"`, `${" ".repeat(600)}|| exit 0"`);
		expect(await signals()).toContain("test_command_changed");
		await captureBaseline(app, local);
		await edit(manifest, '"test":', '"pretest": "node -e 0", "test":');
		expect(await signals()).toContain("test_command_changed");
		await captureBaseline(app, local);
		await edit(manifest, '"test":', '"postinstall": "node -e 0", "test":');
		expect(await signals()).toEqual(["install_script_changed"]);
		await captureBaseline(app, local);
		await edit(manifest, '"test":', '"dependencies": "node -e 0", "test":');
		expect(await signals()).toEqual(["install_script_changed"]);
	});

	it.runIf(process.platform === "win32")(
		"a program placed in the checkout is never run instead of the installed one",
		async () => {
			const app = await copy("working");
			await cp(process.execPath, join(app, "fk-probe.exe"));
			const r = await run("fk-probe", ["--version"], app, 30);
			expect(r).toMatchObject({ ok: false, detail: "Executable unavailable" });
			expect((await run("git", ["--version"], app, 30)).ok).toBe(true);
		},
	);
});

describe("comparison and gate rules", () => {
	async function sample(): Promise<Evidence> {
		const app = await copy("working");
		return (await captureBaseline(app, local)).evidence;
	}
	it("10 incompatible environments are inconclusive, never a pass", async () => {
		const a = await sample();
		const b = evidence.parse({
			...a,
			environment: {
				...a.environment,
				mode: "docker",
				image: "node:22-bookworm-slim",
			},
		});
		const c = compare(a, b);
		expect(c.comparable).toBe(false);
		expect(c.outcome).toBe("inconclusive");
		const g = evaluate(defaultPolicy(), b, a, c);
		expect(g.gate).toBe("INCONCLUSIVE");
		const old = evidence.parse({ ...a, scoringVersion: "0" });
		expect(compare(old, a).outcome).toBe("inconclusive");
	});
	it("a changed policy, a stale baseline and a static scan are not a pass", async () => {
		const a = await sample();
		const c = compare(a, a);
		const strict = { ...defaultPolicy(), minPassed: 1 };
		expect(evaluate(strict, a, a, c).reasons.join(" ")).toContain(
			"policy differs",
		);
		expect(a.policy).toBe(policyFingerprint(defaultPolicy()));
		const later = new Date(Date.now() + 200 * 3_600_000);
		expect(evaluate(defaultPolicy(), a, a, c, later).gate).toBe("INCONCLUSIVE");
		const st = evidence.parse({
			...a,
			environment: { ...a.environment, mode: "static" },
		});
		expect(evaluate(defaultPolicy(), st, null, null).gate).not.toBe("PASS");
	});
	it("a check that passed before cannot hide behind a resource limit", async () => {
		const a = await sample();
		const limited = evidence.parse({
			...a,
			checks: a.checks.map((c) =>
				c.id === "test"
					? { ...c, status: "BLOCKED", failure: "resource_limit" }
					: c,
			),
		});
		const c = compare(a, limited);
		expect(c.outcome).toBe("regressed");
		expect(evaluate(defaultPolicy(), limited, a, c).gate).toBe("FAIL");
		expect(
			evaluate(defaultPolicy(), limited, limited, compare(limited, limited))
				.gate,
		).toBe("INCONCLUSIVE");
		expect(evaluate(defaultPolicy(), limited, null, null).gate).toBe(
			"INCONCLUSIVE",
		);
	});
	const docker =
		spawnSync("docker", ["image", "inspect", "node:22-bookworm-slim"], {
			stdio: "ignore",
			timeout: 5000,
		}).status === 0;
	it.each([
		["times out", "setInterval(() => {}, 1000)", local],
		...(docker
			? [["exits 137", "process.exit(137)", { mode: "docker" }] as const]
			: []),
	] as const)(
		"a failing build that now %s cannot hide the tests",
		async (_name, code, options) => {
			const app = await copy("working");
			const manifest = join(app, "package.json");
			const pkg = JSON.parse(await readFile(manifest, "utf8"));
			pkg.scripts.build = "node build.js";
			await writeFile(manifest, JSON.stringify(pkg));
			await writeFile(join(app, "build.js"), "process.exit(1)");
			const b = await captureBaseline(app, options);
			expect(b.evidence.checks.map((c) => c.status)).toEqual([
				"PASSED",
				"FAILED",
				"PASSED",
			]);
			await writeFile(join(app, "build.js"), code);
			const v = await verify(app, { ...options, timeout: 15 });
			expect(v.evidence.checks[2].status).toBe("BLOCKED");
			expect(v.summary.gate).toBe("FAIL");
		},
	);
	it("tests already skipped in the baseline are not blamed on the change", async () => {
		const a = await sample();
		const skipped = evidence.parse({
			...a,
			checks: a.checks.map((c) =>
				c.id === "test"
					? { ...c, status: "NOT VERIFIED", failure: "skipped_tests" }
					: c,
			),
		});
		const gate = (x: Evidence, y: Evidence) =>
			evaluate(defaultPolicy(), y, x, compare(x, y)).gate;
		expect(gate(skipped, skipped)).toBe("INCONCLUSIVE");
		expect(gate(a, skipped)).toBe("FAIL");
	});
	it("a blocked check is infrastructure, and skipped tests fail a required check", async () => {
		const a = await sample();
		const blocked = evidence.parse({
			...a,
			checks: a.checks.map((c) =>
				c.id === "test"
					? { ...c, status: "BLOCKED", evidence: "Docker daemon unavailable" }
					: c,
			),
		});
		expect(compare(a, blocked).outcome).toBe("infrastructure_failure");
		const skipped = evidence.parse({
			...a,
			checks: a.checks.map((c) =>
				c.id === "test"
					? { ...c, status: "NOT VERIFIED", failure: "skipped_tests" }
					: c,
			),
		});
		expect(evaluate(defaultPolicy(), skipped, null, null).gate).toBe("FAIL");
	});
	it("a high score never overrides a failed mandatory check", async () => {
		const a = await sample();
		const failed = evidence.parse({
			...a,
			score: 100,
			checks: a.checks.map((c) =>
				c.id === "install" ? { ...c, status: "FAILED" } : c,
			),
		});
		expect(evaluate(defaultPolicy(), failed, null, null).gate).toBe("FAIL");
	});
	it("evidence never carries file contents or secrets from the environment", async () => {
		const app = await copy("working");
		await writeFile(
			join(app, "config.js"),
			'module.exports = "very-private-value";\n',
		);
		process.env.FK_TEST_SECRET = "sk-test-0123456789abcdefghij";
		try {
			const { evidence: ev } = await captureBaseline(app, local);
			const text = JSON.stringify(ev);
			expect(text).not.toContain("very-private-value");
			expect(text).not.toContain("sk-test-0123456789abcdefghij");
			expect(text).not.toContain(app);
		} finally {
			delete process.env.FK_TEST_SECRET;
		}
	});
});

describe("MCP server", () => {
	it.skipIf(process.platform === "win32")(
		"restricts paths to authorized roots, symlinks included",
		async () => {
			const app = await copy("working");
			const outside = await mkdtemp(join(tmpdir(), "fk-outside-"));
			temps.push(outside);
			await symlink(outside, join(app, "escape"));
			await expect(authorize(app, [app])).resolves.toBeTruthy();
			await expect(authorize(join(app, "escape"), [app])).rejects.toThrow(
				/outside/,
			);
			await expect(authorize(join(app, ".."), [app])).rejects.toThrow(
				/outside/,
			);
		},
	);

	it("speaks MCP over stdio and runs the real verification engine", async () => {
		const app = await copy("working");
		const client = new Client({ name: "forkability-test", version: "1.0.0" });
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [CLI, "mcp", "--root", app, "--allow-unsafe-local"],
			stderr: "pipe",
		});
		await client.connect(transport);
		try {
			const listed = (await client.listTools()).tools;
			const tools = listed.map((t) => t.name).sort();
			expect(
				listed
					.filter((t) => t.annotations?.readOnlyHint)
					.map((t) => t.name)
					.sort(),
			).toEqual(["forkability_get_report", "forkability_inspect"]);
			expect(tools).toEqual([
				"forkability_capture_baseline",
				"forkability_get_report",
				"forkability_inspect",
				"forkability_verify",
			]);
			const call = async (name: string, args: Record<string, unknown>) => {
				const r = await client.callTool({ name, arguments: args });
				const content = r.content as { type: string; text: string }[];
				return { error: Boolean(r.isError), text: content[0].text };
			};
			const outside = await call("forkability_inspect", { path: tmpdir() });
			expect(outside.error).toBe(true);
			expect(outside.text).toMatch(/outside/);
			const bad = await call("forkability_verify", {
				path: app,
				timeout: 99999,
			});
			expect(bad.error).toBe(true);
			const ins = await call("forkability_inspect", { path: app });
			expect(JSON.parse(ins.text).projects[0].ecosystem).toBe("Node");
			const none = await call("forkability_get_report", { path: app });
			expect(JSON.parse(none.text).report).toBe(null);
			expect(existsSync(join(app, ".forkability"))).toBe(false);
			const base = await call("forkability_capture_baseline", {
				path: app,
				mode: "local",
			});
			expect(JSON.parse(base.text).baseline.test).toBe("PASSED");
			await edit(join(app, "sum.js"), "a + b", "a - b");
			const v = JSON.parse(
				(await call("forkability_verify", { path: app, mode: "local" })).text,
			);
			expect(v.gate).toBe("FAIL");
			expect(v.regressions[0].check).toBe("test");
			const rep = JSON.parse(
				(await call("forkability_get_report", { path: app })).text,
			);
			expect(rep.fresh).toBe(true);
		} finally {
			await client.close();
		}
	}, 120_000);

	it("refuses host execution unless the server was started with --allow-unsafe-local", async () => {
		const app = await copy("working");
		const client = new Client({ name: "forkability-test", version: "1.0.0" });
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [CLI, "mcp", "--root", app],
				stderr: "pipe",
			}),
		);
		try {
			const r = await client.callTool({
				name: "forkability_capture_baseline",
				arguments: { path: app, mode: "local" },
			});
			expect(r.isError).toBe(true);
			expect((r.content as { text: string }[])[0].text).toMatch(
				/Host execution is disabled/,
			);
		} finally {
			await client.close();
		}
	});
});

describe("Claude Code Stop hook", () => {
	function hook(cwd: string, input: object) {
		return new Promise<{ code: number | null; stderr: string }>((done) => {
			const child = spawn(
				process.execPath,
				[CLI, "hook", "stop", "--unsafe-local"],
				{ cwd },
			);
			let stderr = "";
			child.stderr.on("data", (d) => (stderr += d));
			child.on("close", (code) => done({ code, stderr }));
			child.stdin.end(JSON.stringify(input));
		});
	}
	it("does nothing without a baseline, blocks once on a failed gate, and never loops", async () => {
		const app = await copy("working");
		expect(
			(
				await hook(app, {
					hook_event_name: "Stop",
					stop_hook_active: false,
					cwd: app,
				})
			).code,
		).toBe(0);
		await captureBaseline(app, local);
		await edit(join(app, "sum.js"), "a + b", "a - b");
		const blocked = await hook(app, {
			hook_event_name: "Stop",
			stop_hook_active: false,
			cwd: app,
		});
		expect(blocked.code).toBe(2);
		expect(blocked.stderr).toContain("Regression: test was PASSED");
		const again = await hook(app, {
			hook_event_name: "Stop",
			stop_hook_active: true,
			cwd: app,
		});
		expect(again.code).toBe(0);
		await edit(join(app, "sum.js"), "a - b", "a + b");
		expect(
			(
				await hook(app, {
					hook_event_name: "Stop",
					stop_hook_active: false,
					cwd: app,
				})
			).code,
		).toBe(0);
	}, 120_000);
});

describe("agent configuration", () => {
	it("previews by default and never overwrites existing files", async () => {
		const app = await copy("working");
		const cli = (...a: string[]) =>
			spawnSync(process.execPath, [CLI, ...a], { cwd: app, encoding: "utf8" });
		const preview = cli("init", "--agent", "claude");
		expect(preview.stdout).toContain('"Stop"');
		expect(preview.stdout).toContain('"forkability hook stop"');
		expect(cli("init", "--agent", "claude", "--network").stdout).toContain(
			'"forkability hook stop --network"',
		);
		expect(spawnSync("ls", [".mcp.json"], { cwd: app }).status).not.toBe(0);
		await writeFile(join(app, ".mcp.json"), '{"mcpServers":{}}\n');
		const w = cli("init", "--agent", "claude", "--write");
		expect(w.stdout).toContain(".mcp.json exists; not changed");
		expect(await readFile(join(app, ".mcp.json"), "utf8")).toBe(
			'{"mcpServers":{}}\n',
		);
		expect(
			JSON.parse(await readFile(join(app, ".claude/settings.json"), "utf8"))
				.hooks.Stop,
		).toHaveLength(1);
		const cursor = cli("init", "--agent", "cursor", "--write");
		expect(cursor.status).toBe(0);
		expect(
			JSON.parse(await readFile(join(app, ".cursor/mcp.json"), "utf8"))
				.mcpServers.forkability.type,
		).toBe("stdio");
	});
});

describe("pnpm projects", () => {
	const online = { mode: "local" as const, network: true };

	it("a change is verified, and pnpm settings cannot hide a failing test", async () => {
		const app = await copy("pnpm");
		const base = await captureBaseline(app, online);
		expect(base.evidence.checks.map((c) => c.status)).toEqual([
			"PASSED",
			"PASSED",
			"PASSED",
		]);
		expect(base.evidence.checks[0].evidence).toBe("Exit 0 | pnpm 10.34.9");
		await edit(join(app, "newer.js"), "semver.gt(a, b)", "a > b");
		const broken = await verify(app, online);
		expect(broken.gate.gate).toBe("FAIL");
		expect(broken.comparison?.changes[2].kind).toBe("regression");
		// With this setting pnpm 10 exits with 0 although the test failed.
		await writeFile(join(app, "pnpm-workspace.yaml"), "bail: false\n");
		const hidden = await verify(app, online);
		expect(hidden.gate.gate).not.toBe("PASS");
		expect(hidden.comparison?.integrity.map((i) => i.signal)).toContain(
			"test_config_changed",
		);
	});

	it("a lockfile that does not match, or a pnpm that does not exist, fails", async () => {
		const app = await copy("pnpm");
		await edit(join(app, "package.json"), '"semver": "7.7.2"', '"semver": "7"');
		const stale = await verify(app, online);
		expect(stale.gate.gate).toBe("FAIL");
		expect(stale.evidence.checks[0].evidence).toContain(
			"ERR_PNPM_OUTDATED_LOCKFILE",
		);
		await edit(join(app, "package.json"), "pnpm@10.34.9", "pnpm@10.9999.0");
		const missing = await verify(app, online);
		expect(missing.gate.gate).toBe("FAIL");
		expect(missing.evidence.checks[0].evidence).toBe(
			"pnpm 10.9999.0 does not exist",
		);
	});

	it("without network it is blocked with a hint", async () => {
		const r = await verify(await copy("pnpm"), local);
		expect(r.gate.gate).toBe("INCONCLUSIVE");
		expect(r.evidence.checks[0].failure).toBe("offline_dependencies");
		expect(r.evidence.checks[0].evidence).toContain("--network");
	});
});
