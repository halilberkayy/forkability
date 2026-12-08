#!/usr/bin/env node
import { redact } from "../security/redact.js";
import { parseArgs } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scan } from "../core/scanner.js";
import { limits } from "../runners/execution.js";
import { result, config } from "../schemas/result.js";
import { reports, badge, write } from "../reporters/index.js";
import { VERSION } from "../version.js";
import { agentCommands } from "./agent.js";
const help = `forkability scan <path or GitHub URL> [options]
forkability baseline <path> [--docker|--unsafe-local] [--network] [--policy file]
forkability verify <path> [--policy file] [--json]
forkability compare <baseline.json> <current.json> [--json]
forkability mcp [--root dir ...] [--allow-unsafe-local]
forkability init --agent claude|codex|cursor [--network] [--write]
forkability doctor [path]
forkability report [--output directory] [--format html|json|markdown]
forkability badge [--output directory]
forkability init
Verification exit codes: 0 PASS, 1 FAIL, 3 INCONCLUSIVE, 2 error.
Options:
  --static-only         Inspect files (default)
  --docker              Run supported commands in a local Docker image
  --unsafe-local        Run trusted code with your user permissions
  --network             Permit network for dependency installation
  --no-network          Request offline installation (default)
  --timeout <seconds>   Per command, 1 to 1800 (default 120)
  --output <directory>  Default: forkability-output
  --config <path>       Explicitly trust a configuration file
  --fail-below <score>  Exit 1 for scores below this threshold
  --verbose             Print scoring evidence
  --format <format>     Select report path to display
  --policy <path>       Verification policy (trusted, never read from the repo)
  --store <directory>   Where baselines live (default <path>/.forkability)
  --json                Print the machine-readable summary
  --help, --version`;
async function main() {
	const {
		values: v,
		positionals: [cmd, input, ...extra],
	} = parseArgs({
		allowPositionals: true,
		options: {
			help: { type: "boolean", short: "h" },
			version: { type: "boolean", short: "V" },
			"static-only": { type: "boolean" },
			docker: { type: "boolean" },
			"unsafe-local": { type: "boolean" },
			network: { type: "boolean" },
			"no-network": { type: "boolean" },
			timeout: { type: "string" },
			output: { type: "string" },
			config: { type: "string" },
			verbose: { type: "boolean" },
			format: { type: "string" },
			"fail-below": { type: "string" },
			policy: { type: "string" },
			store: { type: "string" },
			json: { type: "boolean" },
			agent: { type: "string" },
			write: { type: "boolean" },
			root: { type: "string", multiple: true },
			"allow-unsafe-local": { type: "boolean" },
		},
	});
	if (v.help || (!cmd && !v.version)) {
		console.log(help);
		return;
	}
	if (v.version) {
		console.log(VERSION);
		return;
	}
	if (await agentCommands(cmd, input, extra, v)) return;
	if (extra.length || (cmd !== "scan" && input))
		throw Error("Unexpected positional argument");
	const dir = v.output ?? "forkability-output",
		format = v.format ?? "html";
	if (!["html", "json", "markdown"].includes(format))
		throw Error("Invalid format");
	if (cmd === "init") {
		await writeFile(
			"forkability.config.json",
			`${JSON.stringify(
				{ version: 1, scan: { static: true }, execution: { timeout: 120 } },
				null,
				2,
			)}\n`,
			{ flag: "wx" },
		);
		console.log("Created forkability.config.json");
		return;
	}
	if (cmd === "report" || cmd === "badge") {
		const r = result.parse(
			JSON.parse(await readFile(join(dir, "forkability-report.json"), "utf8")),
		);
		if (cmd === "badge") {
			await write(dir, "forkability-badge.svg", badge(r));
			console.log("![Forkability](./forkability-badge.svg)");
		} else {
			await reports(dir, r, format === "markdown");
			console.log(
				join(
					dir,
					`forkability-report.${format === "markdown" ? "md" : format}`,
				),
			);
		}
		return;
	}
	if (cmd !== "scan" || !input)
		throw Error("Use forkability scan <repository>");
	const cfg = config.parse(
		v.config ? JSON.parse(await readFile(v.config, "utf8")) : { version: 1 },
	);
	if (
		[v.docker, v["unsafe-local"], v["static-only"]].filter(Boolean).length >
			1 ||
		(v.network && v["no-network"])
	)
		throw Error("Conflicting options");
	const mode = v["static-only"]
		? "static"
		: v["unsafe-local"]
			? "local"
			: v.docker
				? "docker"
				: cfg.scan?.static
					? "static"
					: cfg.execution?.docker || cfg.scan?.execution === "docker"
						? "docker"
						: "static";
	const timeout = Number(v.timeout ?? cfg.execution?.timeout ?? 120),
		threshold = Number(v["fail-below"] ?? 0);
	if (
		!Number.isInteger(timeout) ||
		timeout < 1 ||
		timeout > 1800 ||
		!Number.isInteger(threshold) ||
		threshold < 0 ||
		threshold > 100
	)
		throw Error("Invalid timeout or threshold");
	if (mode === "local")
		console.error(
			"WARNING: trusted code only. Local commands can access host files and network with your user permissions.",
		);
	if (process.stdout.isTTY && process.env.NO_COLOR === undefined)
		console.log("[ FP ]");
	console.log("[1] Repository inspection");
	const r = await scan(input, {
		mode,
		network: !v["no-network"] && (v.network ?? cfg.scan?.network ?? false),
		timeout,
		memoryMiB: cfg.execution?.memoryLimit ?? limits.memoryMiB,
		cpus: cfg.execution?.cpuLimit ?? limits.cpus,
	});
	console.log(
		"[2] Environment detection:",
		r.projects.map((p) => p.ecosystem).join(", ") || "Unknown",
	);
	console.log(
		"[3] Dependency analysis:",
		r.projects.map((p) => p.manager).join(", ") || "Unknown",
	);
	for (const [i, s] of r.stages.entries())
		console.log(`[${i + 4}] ${s.name}: ${s.status} (${s.evidence})`);
	console.log("[7] Documentation consistency:", r.categories[4].status);
	await reports(dir, r, format === "markdown");
	console.log(`${r.status} | FORKABILITY SCORE: ${r.score}/100`);
	if (v.verbose)
		for (const c of r.categories)
			console.log(c.name, `${c.score}/${c.max}`, c.evidence);
	console.log(
		join(dir, `forkability-report.${format === "markdown" ? "md" : format}`),
	);
	if (["FAILED", "BLOCKED"].includes(r.status) || r.score < threshold)
		process.exitCode = 1;
}
main().catch((e) => {
	console.error(
		"Forkability:",
		e instanceof SyntaxError
			? "Invalid JSON"
			: e instanceof Error
				? redact(e.message).slice(0, 300)
				: "Operation failed",
	);
	process.exitCode = 2;
});
