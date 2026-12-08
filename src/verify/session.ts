import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { snapshot } from "../core/inspect.js";
import { scanDetailed } from "../core/scanner.js";
import { reports } from "../reporters/index.js";
import type { Policy as RunPolicy } from "../runners/execution.js";
import { type Comparison, compare } from "./compare.js";
import {
	buildEvidence,
	type Evidence,
	evidence,
	gitState,
} from "./evidence.js";
import {
	defaultPolicy,
	evaluate,
	type GateResult,
	type Policy,
	policyFingerprint,
	policySchema,
} from "./gate.js";

export type RunOptions = Partial<
	Pick<RunPolicy, "mode" | "network" | "timeout">
> & {
	store?: string;
	policyPath?: string;
};

/** Local verification state lives in an ignored folder unless the caller names another place. */
export async function storeDir(root: string, override?: string) {
	const dir = override ?? join(root, ".forkability");
	// A checkout can contain a committed .forkability entry. Refuse symlinks so
	// writes can never be redirected outside the store.
	const entry = await lstat(dir).catch(() => null);
	if (entry?.isSymbolicLink() || (entry && !entry.isDirectory()))
		throw Error(`${dir} must be a real directory, not a symlink or file`);
	await mkdir(dir, { recursive: true });
	if (!override) {
		const rel = relative(root, await realpath(dir));
		if (rel !== ".forkability")
			throw Error("The .forkability directory resolves outside the repository");
	}
	for (const name of STORE_ENTRIES) {
		const child = await lstat(join(dir, name)).catch(() => null);
		if (child?.isSymbolicLink())
			throw Error(`${join(dir, name)} is a symlink; remove it and retry`);
	}
	await writeSafe(join(dir, ".gitignore"), "*\n");
	return dir;
}

const STORE_ENTRIES = [
	".gitignore",
	"baseline.json",
	"latest.json",
	"latest-summary.json",
	"baseline-report",
	"latest-report",
];

/** Write without following a symlink at the target path. */
async function writeSafe(path: string, data: string) {
	const flags =
		constants.O_WRONLY |
		constants.O_CREAT |
		constants.O_TRUNC |
		(constants.O_NOFOLLOW ?? 0);
	const handle = await open(path, flags, 0o644);
	try {
		await handle.writeFile(data);
	} finally {
		await handle.close();
	}
}

export async function localRoot(input: string) {
	if (/^[a-z]+:\/\//i.test(input))
		throw Error("Baselines and verification need a local checkout path");
	const root = await realpath(input);
	if (!(await stat(root)).isDirectory()) throw Error("Not a directory");
	return root;
}

export async function loadPolicy(path?: string): Promise<Policy> {
	if (!path) return defaultPolicy();
	return policySchema.parse(JSON.parse(await readFile(path, "utf8")));
}

async function readEvidence(path: string): Promise<Evidence | null> {
	let raw: string;
	try {
		raw = await readFile(path, "utf8");
	} catch {
		return null;
	}
	return evidence.parse(JSON.parse(raw));
}

async function scripts(root: string, files: Map<string, string>) {
	if (!files.has("package.json")) return {};
	try {
		const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
		const keys = [
			"preinstall",
			"install",
			"postinstall",
			"prebuild",
			"build",
			"postbuild",
			"pretest",
			"test",
			"posttest",
		];
		return Object.fromEntries(
			keys
				.filter((k) => typeof pkg.scripts?.[k] === "string")
				.map((k) => [k, String(pkg.scripts[k]).slice(0, 500)]),
		);
	} catch {
		return {};
	}
}

/** Fingerprint the working tree exactly as a scan would, without copying or executing anything. */
export async function treeFingerprint(root: string) {
	return snapshot(root, null);
}

async function produce(
	root: string,
	options: RunOptions,
	policy: Policy,
	prior: Evidence | null,
) {
	// Execution settings come only from the caller, never from the stored
	// baseline: the store sits inside the checkout, so a repository could ship a
	// baseline asking for host execution. A different mode than the baseline's
	// makes the comparison inconclusive instead of switching to it.
	const mode = options.mode ?? "docker";
	if (prior && prior.environment.mode !== mode)
		console.error(
			`NOTE: the baseline was captured in ${prior.environment.mode} mode and this run uses ${mode}; the comparison will be inconclusive. Pass the same mode flag as for the baseline.`,
		);
	const run = await scanDetailed(root, {
		mode,
		network: options.network ?? false,
		timeout: options.timeout ?? 120,
		memoryMiB: 768,
		cpus: 1,
	});
	return {
		report: run.result,
		evidence: buildEvidence(
			run.result,
			run.files,
			await gitState(root),
			await scripts(root, run.files),
			policyFingerprint(policy),
		),
	};
}

export async function captureBaseline(input: string, options: RunOptions = {}) {
	const root = await localRoot(input),
		dir = await storeDir(root, options.store),
		policy = await loadPolicy(options.policyPath);
	const { evidence: ev, report } = await produce(root, options, policy, null);
	await writeSafe(
		join(dir, "baseline.json"),
		`${JSON.stringify(ev, null, 2)}\n`,
	);
	await reports(join(dir, "baseline-report"), report, false);
	return { root, dir, evidence: ev };
}

export type Verification = {
	evidence: Evidence;
	baseline: Evidence | null;
	comparison: Comparison | null;
	gate: GateResult;
	summary: ReturnType<typeof summarize>;
	dir: string;
};

export async function verify(
	input: string,
	options: RunOptions = {},
): Promise<Verification> {
	const root = await localRoot(input),
		dir = await storeDir(root, options.store),
		policy = await loadPolicy(options.policyPath);
	let baseline: Evidence | null;
	try {
		baseline = await readEvidence(join(dir, "baseline.json"));
	} catch {
		throw Error(
			"The stored baseline is not a valid evidence report. Capture it again with forkability baseline.",
		);
	}
	const { evidence: ev, report } = await produce(
		root,
		options,
		policy,
		baseline,
	);
	const comparison = baseline ? compare(baseline, ev) : null;
	const gate = evaluate(policy, ev, baseline, comparison);
	const summary = summarize(ev, baseline, comparison, gate);
	await writeSafe(join(dir, "latest.json"), `${JSON.stringify(ev, null, 2)}\n`);
	await writeSafe(
		join(dir, "latest-summary.json"),
		`${JSON.stringify(summary, null, 2)}\n`,
	);
	await reports(join(dir, "latest-report"), report, true);
	return { evidence: ev, baseline, comparison, gate, summary, dir };
}

const statuses = (e: Evidence) =>
	Object.fromEntries(e.checks.map((c) => [c.id, c.status]));

/** Compact result for an agent: what changed, what failed, what remains unknown. */
export function summarize(
	current: Evidence,
	baseline: Evidence | null,
	comparison: Comparison | null,
	gate: GateResult,
) {
	return {
		gate: gate.gate,
		status: comparison?.outcome ?? "no_baseline",
		tree: current.subject.tree,
		revision: current.subject.revision,
		dirty: current.subject.dirty,
		mode: current.environment.mode,
		baseline: baseline ? statuses(baseline) : null,
		current: statuses(current),
		regressions: (comparison?.changes ?? [])
			.filter((c) => c.kind === "regression" || c.kind === "coverage_reduced")
			.map(({ check, previous, current, category }) => ({
				check,
				previous,
				current,
				category: category ?? null,
			})),
		preexisting: (comparison?.changes ?? [])
			.filter((c) => c.kind === "preexisting_failure")
			.map((c) => c.check),
		failures: current.checks
			.filter((c) => c.status === "FAILED")
			.map((c) => ({
				check: c.id,
				command: c.command ?? null,
				category: c.failure ?? null,
				excerpt: (c.excerpt ?? "").slice(-600),
			})),
		integrity: comparison?.integrity ?? [],
		reasons: gate.reasons,
		limitations: [
			...(comparison?.limitations ?? []),
			"Passing checks show that these commands succeeded under the recorded conditions. They do not show that the code is correct, secure or complete.",
		],
	};
}

export async function latest(input: string, store?: string) {
	const root = await localRoot(input),
		dir = await storeDir(root, store);
	const ev = await readEvidence(join(dir, "latest.json"));
	if (!ev) return null;
	const tree = await treeFingerprint(root);
	return {
		evidence: ev,
		fresh: tree === ev.subject.tree,
		summary: JSON.parse(
			await readFile(join(dir, "latest-summary.json"), "utf8").catch(
				() => "null",
			),
		),
	};
}
