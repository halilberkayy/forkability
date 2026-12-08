import { createHash } from "node:crypto";
import {
	copyFile,
	mkdir,
	mkdtemp,
	rm,
	stat,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { Result } from "../schemas/result.js";
import { run } from "../runners/process.js";
import { image } from "../runners/execution.js";
import { redact } from "../security/redact.js";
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
		scriptHashes: hashes,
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
// pnpm-workspace.yaml is here because its scriptShell and bail settings can turn
// a failing script into a successful one.
const TEST_CONFIG =
	/(^|\/)((vitest|jest|playwright|mocha|ava)\.config\.[cm]?[jt]s|\.mocharc\.[a-z]+|pytest\.ini|tox\.ini|conftest\.py|pnpm-workspace\.yaml|\.forkability-policy\.json)$/;
/** Heuristic test-file detection. Reported as a signal, never as proof. */
export const TEST_FILE =
	/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;

function pick(files: Map<string, string>, pattern: RegExp) {
	return Object.fromEntries(
		[...files].filter(([path]) => pattern.test(path)).sort(),
	);
}

/**
 * Read HEAD and dirty state. Repository config can name programs that git runs
 * while comparing files (clean filters, fsmonitor), so status runs against a
 * temporary git directory with its own config and a copy of the index.
 */
export async function gitState(root: string) {
	const unknown = { revision: null, dirty: null };
	const env = {
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
		GIT_TERMINAL_PROMPT: "0",
		GIT_OPTIONAL_LOCKS: "0",
	};
	// rev-parse only resolves names and paths; it does not read file contents.
	const parse = async (...args: string[]) => {
		const r = await run(
			"git",
			["-c", "safe.bareRepository=explicit", "rev-parse", ...args],
			root,
			10,
			env,
		);
		return r.ok ? r.text.replace(/\r?\n$/, "") : null;
	};
	const revision = await parse("--verify", "HEAD");
	if (!revision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision))
		return unknown;
	const top = await parse("--show-toplevel"),
		objects = await parse("--git-path", "objects"),
		index = await parse("--git-path", "index"),
		exclude = await parse("--git-path", "info/exclude");
	if (!top || !objects || !index) return { revision, dirty: null };
	const dir = await mkdtemp(join(tmpdir(), "forkability-git-"));
	try {
		const sha256Repo = revision.length === 64;
		await mkdir(join(dir, "refs"));
		await mkdir(join(dir, "info"));
		await writeFile(join(dir, "HEAD"), `${revision}\n`);
		await writeFile(
			join(dir, "config"),
			`[core]\n\trepositoryformatversion = ${sha256Repo ? 1 : 0}\n\tbare = false\n${sha256Repo ? "[extensions]\n\tobjectFormat = sha256\n" : ""}`,
		);
		const source = resolve(root, index);
		await copyFile(source, join(dir, "index"));
		// Git compares file times with the index time, so the copy keeps it.
		const times = await stat(source);
		await utimes(join(dir, "index"), times.atime, times.mtime);
		if (exclude)
			await copyFile(resolve(root, exclude), join(dir, "info/exclude")).catch(
				() => {},
			);
		const st = await run(
			"git",
			[
				"status",
				"--porcelain=v1",
				"--untracked-files=normal",
				"--ignore-submodules=all",
				"--",
				".",
			],
			root,
			20,
			{
				...env,
				GIT_DIR: dir,
				GIT_WORK_TREE: top,
				GIT_OBJECT_DIRECTORY: resolve(root, objects),
			},
		);
		return { revision, dirty: st.ok ? st.text.trim().length > 0 : null };
	} catch {
		return { revision, dirty: null };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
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
		// Shown shortened and redacted; compared by the hash of the full value.
		scripts: Object.fromEntries(
			Object.entries(scripts).map(([k, v]) => [k, redact(v).slice(0, 500)]),
		),
		scriptHashes: Object.fromEntries(
			Object.entries(scripts).map(([k, v]) => [k, sha256(v)]),
		),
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
