import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { run } from "../runners/process.js";
import { compare } from "../verify/compare.js";
import { evidence } from "../verify/evidence.js";
import { evaluate, defaultPolicy } from "../verify/gate.js";
import {
	captureBaseline,
	summarize,
	verify,
	type RunOptions,
	localRoot,
} from "../verify/session.js";

type Values = Record<string, string | boolean | string[] | undefined>;
export const EXIT = { PASS: 0, FAIL: 1, ERROR: 2, INCONCLUSIVE: 3 } as const;

function runOptions(v: Values): RunOptions {
	if (v.docker && v["unsafe-local"]) throw Error("Conflicting options");
	if (v["unsafe-local"])
		console.error(
			"WARNING: trusted code only. Local commands can access host files and network with your user permissions.",
		);
	const timeout = v.timeout === undefined ? undefined : Number(v.timeout);
	if (
		timeout !== undefined &&
		(!Number.isInteger(timeout) || timeout < 1 || timeout > 1800)
	)
		throw Error("Invalid timeout");
	return {
		mode: v["unsafe-local"] ? "local" : v.docker ? "docker" : undefined,
		network: v.network ? true : v["no-network"] ? false : undefined,
		timeout,
		store: v.store as string | undefined,
		policyPath: v.policy as string | undefined,
	};
}

function printSummary(s: ReturnType<typeof summarize>, json: boolean) {
	if (json) {
		console.log(JSON.stringify(s, null, 2));
		return;
	}
	console.log(
		`GATE ${s.gate} | ${s.status.replace("_", " ")} | tree ${s.tree.slice(0, 12)}${s.dirty ? " (uncommitted changes)" : ""}`,
	);
	for (const [id, st] of Object.entries(s.current))
		console.log(
			`  ${id.padEnd(8)} ${s.baseline ? `${String(s.baseline[id]).padEnd(13)} -> ` : ""}${st}`,
		);
	for (const r of s.reasons) console.log(`  - ${r}`);
	for (const f of s.failures)
		if (f.excerpt)
			console.log(
				`\n[${f.check}] ${f.command}\n${f.excerpt.trim().split("\n").slice(-28).join("\n")}`,
			);
}

const CLAUDE_MCP = {
	mcpServers: { forkability: { command: "forkability", args: ["mcp"] } },
};
const claudeHook = (network: boolean) => ({
	hooks: {
		Stop: [
			{
				hooks: [
					{
						type: "command",
						command: `forkability hook stop${network ? " --network" : ""}`,
						timeout: 900,
					},
				],
			},
		],
	},
});
const CURSOR_MCP = {
	mcpServers: {
		forkability: {
			type: "stdio",
			command: "forkability",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: Cursor expands it
			args: ["mcp", "--root", "${workspaceFolder}"],
		},
	},
};

async function writeNew(path: string, data: unknown) {
	if (existsSync(path)) {
		console.log(
			`${path} exists; not changed. Merge this into it yourself:\n${JSON.stringify(data, null, 2)}`,
		);
		return;
	}
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx" });
	console.log(`Created ${path}`);
}

async function init(agent: string, write: boolean, network: boolean) {
	if (agent === "claude") {
		const hook = claudeHook(network);
		console.log(`Claude Code, project scope. Files are only written with --write and never overwritten.

.mcp.json
${JSON.stringify(CLAUDE_MCP, null, 2)}

.claude/settings.json (optional Stop hook: when a baseline exists, verify before Claude finishes;
a failed gate sends the reasons back to Claude once per stop)
${JSON.stringify(hook, null, 2)}

Then: forkability baseline .${network ? " --network" : ""}   (before the agent starts changing code)
${network ? "" : "\nDoes the project install packages? Run this with --network, and the baseline too.\nNetwork is then allowed for the install step only."}`);
		if (write) {
			await writeNew(".mcp.json", CLAUDE_MCP);
			await writeNew(join(".claude", "settings.json"), hook);
		}
	} else if (agent === "cursor") {
		console.log(
			`Cursor, project scope (.cursor/mcp.json):\n${JSON.stringify(CURSOR_MCP, null, 2)}`,
		);
		if (write) await writeNew(join(".cursor", "mcp.json"), CURSOR_MCP);
	} else if (agent === "codex") {
		console.log(`Codex reads MCP servers from its own configuration. Add the server with:

  codex mcp add forkability -- forkability mcp

Verification can take minutes. Raise the limit in the same server's entry in config.toml:

  tool_timeout_sec = 900

This changes your Codex configuration, so forkability does not run it for you.`);
	} else throw Error("Use --agent claude, codex or cursor");
}

async function readStdin(limit = 1_000_000) {
	let data = "";
	for await (const chunk of process.stdin) {
		data += chunk;
		if (data.length > limit) throw Error("Hook input too large");
	}
	return data;
}

/**
 * Claude Code Stop hook. Exit 2 with a reason on stderr asks Claude to keep
 * working; any other outcome lets it stop. Exit 1 shows stderr to the user only,
 * so a result that could not be established is never silent. stop_hook_active is set when Claude
 * is already continuing because of a stop hook, so at most one correction round
 * is requested per stop and the hook cannot loop.
 */
async function stopHook(options: RunOptions) {
	let input: { stop_hook_active?: boolean; cwd?: string } = {};
	try {
		input = JSON.parse((await readStdin()) || "{}");
	} catch {
		return 0;
	}
	if (input.stop_hook_active) return 0;
	const root = input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
	if (!existsSync(join(root, ".forkability", "baseline.json"))) return 0;
	try {
		// Stored results sit inside the checkout, so they never decide the hook.
		const { summary } = await verify(root, options);
		if (summary.gate === "PASS") return 0;
		if (summary.gate !== "FAIL") {
			console.error(
				`Forkability ${summary.gate}, not verified: ${summary.reasons.slice(0, 3).join(" ")}`.slice(
					0,
					600,
				),
			);
			return 1;
		}
		const lines = [
			"Forkability verification failed for the current files. Fix these before finishing, or explain why they are expected:",
			...summary.reasons.slice(0, 8).map((r: string) => `- ${r}`),
			...summary.failures
				.slice(0, 2)
				.map(
					(f: { check: string; excerpt: string }) =>
						`[${f.check} output]\n${f.excerpt.slice(-500)}`,
				),
			"Full summary: .forkability/latest-summary.json",
		];
		console.error(lines.join("\n").slice(0, 3000));
		return 2;
	} catch (e) {
		console.error(
			`Forkability hook error: ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`,
		);
		return 1;
	}
}

async function doctor(path: string) {
	const rows: [string, boolean, string][] = [];
	const major = Number(process.versions.node.split(".")[0]);
	rows.push(["Node.js >= 22", major >= 22, process.version]);
	const git = await run("git", ["--version"], process.cwd(), 10);
	rows.push(["git", git.ok, git.ok ? git.text.trim() : "not found"]);
	const docker = await run(
		"docker",
		["info", "--format", "{{.ServerVersion}}"],
		process.cwd(),
		20,
		{ HOME: process.env.HOME },
	);
	rows.push([
		"Docker daemon (needed for --docker, the default for verify)",
		docker.ok,
		docker.ok ? docker.text.trim() : "unavailable",
	]);
	if (docker.ok)
		for (const img of ["node:22-bookworm-slim", "python:3.12-slim"]) {
			const has = await run(
				"docker",
				["image", "inspect", "--format", "ok", img],
				process.cwd(),
				20,
				{ HOME: process.env.HOME },
			);
			rows.push([
				`Image ${img}`,
				has.ok,
				has.ok ? "present" : `missing: docker pull ${img}`,
			]);
		}
	try {
		const root = await localRoot(path);
		const base = join(root, ".forkability", "baseline.json");
		let ok = false,
			note = "none: run forkability baseline";
		if (existsSync(base)) {
			const ev = evidence.safeParse(JSON.parse(await readFile(base, "utf8")));
			ok = ev.success;
			note = ev.success
				? `captured ${ev.data.createdAt} (${ev.data.environment.mode})`
				: "invalid";
		}
		rows.push([`Baseline in ${path}`, ok, note]);
		for (const f of [".mcp.json", ".cursor/mcp.json"])
			if (existsSync(join(root, f))) {
				const has = (await readFile(join(root, f), "utf8")).includes(
					"forkability",
				);
				rows.push([
					`MCP config ${f}`,
					has,
					has ? "lists forkability" : "does not list forkability",
				]);
			}
	} catch (e) {
		rows.push([
			`Path ${path}`,
			false,
			e instanceof Error ? e.message : "unreadable",
		]);
	}
	for (const [name, ok, note] of rows)
		console.log(`${ok ? "ok  " : "warn"}  ${name}: ${note}`);
}

/** Returns true when the command was handled here. */
export async function agentCommands(
	cmd: string | undefined,
	input: string | undefined,
	extra: string[],
	v: Values,
): Promise<boolean> {
	if (cmd === "baseline") {
		if (!input || extra.length) throw Error("Use forkability baseline <path>");
		const b = await captureBaseline(input, runOptions(v));
		console.log(
			`Baseline captured (${b.evidence.environment.mode}, tree ${b.evidence.subject.tree.slice(0, 12)}${b.evidence.subject.dirty ? ", uncommitted changes" : ""})`,
		);
		for (const c of b.evidence.checks)
			console.log(`  ${c.id.padEnd(8)} ${c.status} (${c.evidence})`);
		console.log(join(b.dir, "baseline.json"));
		return true;
	}
	if (cmd === "verify") {
		if (!input || extra.length) throw Error("Use forkability verify <path>");
		const r = await verify(input, runOptions(v));
		printSummary(r.summary, Boolean(v.json));
		process.exitCode = EXIT[r.gate.gate];
		return true;
	}
	if (cmd === "compare") {
		if (!input || extra.length !== 1)
			throw Error("Use forkability compare <baseline.json> <current.json>");
		const [a, b] = await Promise.all(
			[input, extra[0]].map(async (p) =>
				evidence.parse(JSON.parse(await readFile(p, "utf8"))),
			),
		);
		const c = compare(a, b);
		const policy = defaultPolicy();
		const g = evaluate(
			v.policy
				? await import("../verify/session.js").then((m) =>
						m.loadPolicy(v.policy as string),
					)
				: policy,
			b,
			a,
			c,
		);
		printSummary(summarize(b, a, c, g), Boolean(v.json));
		process.exitCode = EXIT[g.gate];
		return true;
	}
	if (cmd === "mcp") {
		if (input) throw Error("Unexpected positional argument");
		const { serve } = await import("../mcp/server.js");
		const roots = (v.root as string[] | undefined) ?? [process.cwd()];
		await serve({ roots, allowUnsafeLocal: Boolean(v["allow-unsafe-local"]) });
		return true;
	}
	if (cmd === "hook") {
		if (input !== "stop") throw Error("Use forkability hook stop");
		process.exitCode = await stopHook(runOptions(v));
		return true;
	}
	if (cmd === "doctor") {
		await doctor(input ?? ".");
		return true;
	}
	if (cmd === "init" && v.agent) {
		await init(String(v.agent), Boolean(v.write), Boolean(v.network));
		return true;
	}
	return false;
}
