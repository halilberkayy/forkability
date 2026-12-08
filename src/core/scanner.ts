import { mkdtemp, mkdir, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { inspect, snapshot } from "./inspect.js";
import { result, type Project, type Stage } from "../schemas/result.js";
import { execute, type Policy } from "../runners/execution.js";
import { run } from "../runners/process.js";
import { publicMetadata } from "../security/redact.js";
const LIFECYCLE = [
	"prepublish",
	...["install", "prepare", "build", "test"].flatMap((s) => [
		`pre${s}`,
		s,
		`post${s}`,
	]),
];
/** Script bodies of the project that gets executed, read from the snapshot before anything runs. */
async function lifecycleScripts(
	work: string,
	projects: Project[],
): Promise<Record<string, string>> {
	if (projects.length !== 1 || projects[0].ecosystem !== "Node") return {};
	const manifest = join(work, projects[0].path, "package.json");
	const declared = JSON.parse(await readFile(manifest, "utf8")).scripts ?? {};
	return Object.fromEntries(
		LIFECYCLE.filter((k) => typeof declared[k] === "string").map((k) => [
			k,
			declared[k],
		]),
	);
}
export async function scan(input: string, policy: Policy) {
	return (await scanDetailed(input, policy)).result;
}
/** Scan and also return the content hash of every snapshotted file (path -> sha256). */
export async function scanDetailed(input: string, policy: Policy) {
	const files = new Map<string, string>();
	const temp = await mkdtemp(join(tmpdir(), "forkability-"));
	try {
		const home = join(temp, "home"),
			work = join(temp, "work");
		await mkdir(home);
		await mkdir(work);
		let root = input,
			source = basename(input),
			revision: string | null = null;
		if (/^[a-z]+:\/\//i.test(input)) {
			if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(input))
				throw Error("Use a public HTTPS GitHub repository URL");
			root = join(temp, "clone");
			source = input;
			const gitEnv = {
				HOME: home,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
				GIT_TERMINAL_PROMPT: "0",
				GIT_ALLOW_PROTOCOL: "https",
			};
			const cloned = await run(
				"git",
				[
					"-c",
					`core.hooksPath=${home}`,
					"clone",
					"--depth=1",
					"--no-tags",
					"--",
					input,
					root,
				],
				temp,
				policy.timeout,
				gitEnv,
			);
			if (!cloned.ok) throw Error(`Clone failed: ${cloned.detail}`);
			const rev = await run("git", ["rev-parse", "HEAD"], root, 10, gitEnv);
			if (/^[a-f0-9]{40,64}$/.test(rev.text.trim())) revision = rev.text.trim();
		} else {
			root = await realpath(input);
			source = basename(root);
		}
		const snapshotHash = await snapshot(root, work, files);
		const projects = await inspect(work),
			scripts = await lifecycleScripts(work, projects),
			stages = await execute(work, projects, policy, home);
		for (const s of stages)
			if (s.excerpt) s.excerpt = s.excerpt.split(temp).join("<workspace>");
		if (projects.length === 1) {
			const p = projects[0];
			for (const [index, s] of stages.entries()) {
				if (s.status !== "FAILED") continue;
				const relevant = [/\b(ci|install)\b/, /\bbuild\b/, /\b(test|pytest)\b/][
					index
				];
				for (const command of p.docs.filter((d) => relevant.test(d)))
					p.mismatches.push(`${command} | Execution failed`);
			}
		}
		const all = (f: (p: (typeof projects)[number]) => boolean) =>
			projects.length > 0 && projects.every(f);
		function category(
			name: string,
			max: number,
			pass: boolean,
			evidence: string,
			status?: Stage["status"],
		) {
			return {
				name,
				max,
				score: pass ? max : 0,
				status: status ?? (pass ? "OBSERVED" : "NOT VERIFIED"),
				evidence,
			};
		}
		const categories = [
			category(
				"Repository setup",
				15,
				all((p) => p.files.includes("README.md")),
				"Manifest and README in every project directory",
			),
			...stages.map((s, i) =>
				category(
					s.name,
					[20, 25, 20][i],
					s.status === "PASSED",
					s.evidence,
					s.status,
				),
			),
			category(
				"Documentation",
				10,
				all(
					(p) =>
						p.docs.some((d) =>
							/^(npm|yarn|pnpm|bun|python|pip|pytest)\b/.test(d),
						) && !p.mismatches.length,
				),
				"Recognized commands and no detected mismatch in every project",
			),
			category(
				"Environment",
				10,
				all((p) => p.runtime.length > 0 && !p.missingEnv.length),
				"Runtime declared and discovered environment names documented in every project",
			),
		];
		const passed = stages.filter((s) => s.status === "PASSED").length;
		const status =
			policy.mode === "static"
				? "STATIC INSPECTION"
				: stages.some((s) => s.status === "FAILED")
					? "FAILED"
					: stages.some((s) => s.status === "BLOCKED")
						? "BLOCKED"
						: passed === 3
							? "VERIFIED"
							: passed
								? "PARTIALLY VERIFIED"
								: "NOT VERIFIED";
		const parsed = result.parse(
			publicMetadata({
				version: "0.1.0",
				timestamp: new Date().toISOString(),
				source,
				revision,
				snapshotHash,
				node: process.version,
				...policy,
				projects,
				stages,
				categories,
				score: categories.reduce((n, c) => n + c.score, 0),
				status,
			}),
		);
		return { result: parsed, files, scripts };
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}
