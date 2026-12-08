import { createHash } from "node:crypto";
import { z } from "zod";
import type { Result } from "../schemas/result.js";
import { run } from "../runners/process.js";
import { image } from "../runners/execution.js";
import { VERSION } from "../version.js";

export const EVIDENCE_SCHEMA = "forkability.evidence/1";
export const SCORING_VERSION = "1";

const checkId = z.enum(["install", "build", "test"]);
export type CheckId = z.infer<typeof checkId>;
const status = z.enum(["PASSED", "FAILED", "BLOCKED", "NOT VERIFIED"]);
const hashes = z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/));

export const evidence = z.object({
	schema: z.literal(EVIDENCE_SCHEMA),
	scoringVersion: z.string(),
	scannerVersion: z.string(),
	createdAt: z.iso.datetime(),
	subject: z.object({
		source: z.string(),
		revision: z.string().nullable(),
		dirty: z.boolean().nullable(),
		tree: z.string().regex(/^[a-f0-9]{64}$/),
	}),
	environment: z.object({
		mode: z.enum(["static", "docker", "local"]),
		network: z.boolean(),
		timeout: z.number(),
		memoryMiB: z.number(),
		cpus: z.number(),
		node: z.string(),
		image: z.string().nullable(),
		platform: z.string(),
	}),
	inputs: z.object({
		fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
		lockfiles: hashes,
		manifests: hashes,
		testConfig: hashes,
		testFiles: hashes,
		scripts: z.record(z.string(), z.string()),
	}),
	checks: z.array(
		z.object({
			id: checkId,
			status,
			evidence: z.string(),
			command: z.string().optional(),
			durationMs: z.number().optional(),
			exitCode: z.number().optional(),
			failure: z.string().optional(),
			excerpt: z.string().optional(),
		}),
	),
	coverage: z.object({
		executed: z.number().int(),
		passed: z.number().int(),
		total: z.number().int(),
	}),
	policy: z.string().nullable(),
	score: z.number(),
	status: z.string(),
});
export type Evidence = z.infer<typeof evidence>;

export const sha256 = (value: string) =>
	createHash("sha256").update(value).digest("hex");

const LOCKFILE =
	/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt)$/;
const MANIFEST = /(^|\/)(package\.json|pyproject\.toml|setup\.cfg|Pipfile)$/;
const TEST_CONFIG =
	/(^|\/)((vitest|jest|playwright|mocha|ava)\.config\.[cm]?[jt]s|\.mocharc\.[a-z]+|pytest\.ini|tox\.ini|conftest\.py|\.forkability-policy\.json)$/;
/** Heuristic test-file detection. Reported as a signal, never as proof. */
export const TEST_FILE =
	/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;

function pick(files: Map<string, string>, pattern: RegExp) {
	return Object.fromEntries(
		[...files].filter(([path]) => pattern.test(path)).sort(),
	);
}

/** Read HEAD and dirty state without running repository hooks or fsmonitor commands. */
export async function gitState(root: string) {
	const env = {
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
		GIT_TERMINAL_PROMPT: "0",
		GIT_OPTIONAL_LOCKS: "0",
	};
	const safe = [
		"-c",
		"core.fsmonitor=false",
		"-c",
		"core.hooksPath=/dev/null",
		"-c",
		`safe.directory=${root}`,
		"-C",
		root,
	];
	const head = await run("git", [...safe, "rev-parse", "HEAD"], root, 10, env);
	const revision =
		head.ok && /^[a-f0-9]{40,64}$/.test(head.text.trim())
			? head.text.trim()
			: null;
	if (!revision) return { revision: null, dirty: null };
	const st = await run(
		"git",
		[...safe, "status", "--porcelain=v1", "--untracked-files=normal"],
		root,
		20,
		env,
	);
	return { revision, dirty: st.ok ? st.text.trim().length > 0 : null };
}

export function buildEvidence(
	r: Result,
	files: Map<string, string>,
	git: { revision: string | null; dirty: boolean | null },
	scripts: Record<string, string>,
	policyFingerprint: string | null,
): Evidence {
	const ids: CheckId[] = ["install", "build", "test"];
	const checks = r.stages.map((s, i) => ({ id: ids[i], ...s }));
	const inputs = {
		lockfiles: pick(files, LOCKFILE),
		manifests: pick(files, MANIFEST),
		testConfig: pick(files, TEST_CONFIG),
		testFiles: pick(files, TEST_FILE),
		scripts,
	};
	return evidence.parse({
		schema: EVIDENCE_SCHEMA,
		scoringVersion: SCORING_VERSION,
		scannerVersion: VERSION,
		createdAt: r.timestamp,
		subject: {
			source: r.source,
			revision: r.revision ?? git.revision,
			dirty: git.dirty,
			tree: r.snapshotHash,
		},
		environment: {
			mode: r.mode,
			network: r.network,
			timeout: r.timeout,
			memoryMiB: r.memoryMiB,
			cpus: r.cpus,
			node: r.node,
			image:
				r.mode !== "docker"
					? null
					: r.projects[0]?.manager === "pip"
						? "python:3.12-slim"
						: image,
			platform: `${process.platform}-${process.arch}`,
		},
		inputs: { fingerprint: sha256(JSON.stringify(inputs)), ...inputs },
		checks,
		coverage: {
			executed: checks.filter((c) => ["PASSED", "FAILED"].includes(c.status))
				.length,
			passed: checks.filter((c) => c.status === "PASSED").length,
			total: checks.length,
		},
		policy: policyFingerprint,
		score: r.score,
		status: r.status,
	});
}
