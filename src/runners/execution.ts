import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { Project, Stage, Result } from "../schemas/result.js";
import { run, searchPath } from "./process.js";
import { redact } from "../security/redact.js";
export type Policy = Pick<
	Result,
	"mode" | "network" | "timeout" | "memoryMiB" | "cpus"
>;
export const image = "node:22-bookworm-slim";
const pythonImage = "python:3.12-slim";
/** pnpm is not in the image. It lives here, where the project cannot change it. */
const pnpmHome = "/pnpm";
/** On the same filesystem as the project, so packages are linked, not copied. It stays: they can run from it. */
const pnpmStore = "/work/node_modules/.pnpm-store";
const storeSettings = (dir: string) => ({
	npm_config_store_dir: dir, // pnpm 9 and 10
	pnpm_config_store_dir: dir, // pnpm 11 and 12
});
/** Container limits when the caller names none. The workspace lives in this memory. */
export const limits = {
	memoryMiB: 4096,
	cpus: Math.min(2, availableParallelism()),
};
function notExecuted(projects: Project[], mode: Policy["mode"]) {
	if (mode === "static") return "Static inspection runs no commands";
	if (!projects.length) return "No supported project manifest found";
	if (projects.length > 1)
		return `Found ${projects.length} projects. Name the folder of one of them`;
	const { ecosystem, manager } = projects[0];
	if (ecosystem === "Node" && manager === "undetermined")
		return "No lockfile found. Execution needs package-lock.json or pnpm-lock.yaml";
	if (manager === "ambiguous") return "More than one package manager found";
	if (manager === "pnpm")
		return "Execution supports pnpm 9 to 12, and this project needs another version";
	return `Execution supports npm, pnpm and pip, not this ${ecosystem} project (${manager})`;
}
export async function execute(
	root: string,
	projects: Project[],
	policy: Policy,
	home: string,
) {
	const stages: Stage[] = ["Installation", "Build", "Tests"].map((name) => ({
		name,
		status: "NOT VERIFIED",
		evidence: notExecuted(projects, policy.mode),
	}));
	if (
		policy.mode === "static" ||
		projects.length !== 1 ||
		!(
			["npm", "pip"].includes(projects[0].manager) ||
			(projects[0].manager === "pnpm" && projects[0].managerVersion)
		)
	)
		return stages;
	const p = projects[0],
		cwd = join(root, p.path),
		container = `forkability-${randomUUID()}`;
	const docker = (args: string[]) =>
		run("docker", args, home, policy.timeout, {
			HOME: process.env.HOME,
			USERPROFILE: process.env.USERPROFILE,
		});
	const python = p.manager === "pip",
		pnpm = p.manager === "pnpm",
		bin = python ? "python" : p.manager,
		tools = policy.mode === "docker" ? pnpmHome : join(home, "pnpm");
	const interpreter = process.platform === "win32" ? "python" : "python3";
	const venv = join(home, "venv");
	const localPython = join(
		venv,
		process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
	);
	const environment: NodeJS.ProcessEnv = {
		HOME: home,
		USERPROFILE: home,
		npm_config_cache: join(home, "cache"),
		npm_config_offline: String(!policy.network),
		PIP_CONFIG_FILE: process.platform === "win32" ? "NUL" : "/dev/null",
	};
	if (pnpm)
		Object.assign(environment, storeSettings(join(home, "pnpm-store")), {
			// Scripts often call pnpm themselves.
			PATH: [join(tools, "node_modules", ".bin"), ...searchPath()].join(
				delimiter,
			),
		});
	let cleanup = false;
	const blocked = (detail: string) =>
		stages.map((s) => ({ ...s, status: "BLOCKED" as const, evidence: detail }));
	try {
		// pnpm itself has to be downloaded, whatever the project depends on.
		if (pnpm && !policy.network)
			return stages.map((s, i) => ({
				...s,
				status: "BLOCKED" as const,
				failure: i ? undefined : ("offline_dependencies" as const),
				evidence: i
					? "Installation needs network access"
					: "pnpm is downloaded for the installation. Rerun with --network to allow it.",
			}));
		if (policy.mode === "docker") {
			if (!(await docker(["info", "--format", "{{.ServerVersion}}"])).ok)
				return blocked("Docker daemon unavailable");
			if (cwd.includes(",")) return blocked("Unsupported mount path");
			cleanup = true;
			const start = await docker([
				"run",
				"--detach",
				"--pull=never",
				"--name",
				container,
				"--user",
				"1000:1000",
				"--network",
				policy.network ? "bridge" : "none",
				"--cap-drop=ALL",
				"--security-opt=no-new-privileges",
				"--read-only",
				"--pids-limit=512",
				"--memory",
				`${policy.memoryMiB}m`,
				"--memory-swap",
				`${policy.memoryMiB}m`,
				"--cpus",
				String(policy.cpus),
				"--log-driver=none",
				"--tmpfs",
				// exec: project tools such as node_modules/.bin run from here.
				`/work:rw,exec,size=${Math.floor(policy.memoryMiB / 2)}m,uid=1000,gid=1000`,
				"--tmpfs",
				`/tmp:rw,size=${Math.floor(policy.memoryMiB / 4)}m`,
				"--mount",
				`type=bind,source=${cwd},destination=/source,readonly`,
				"-e",
				"HOME=/tmp",
				"-e",
				"PYTHONPATH=/work/.packages",
				...(pnpm
					? [
							"--tmpfs",
							`${pnpmHome}:rw,exec,size=256m,mode=755`,
							"-e",
							`PATH=${pnpmHome}/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
							...Object.entries(storeSettings(pnpmStore)).flatMap((e) => [
								"-e",
								e.join("="),
							]),
						]
					: []),
				"-w",
				"/work",
				python ? pythonImage : image,
				"sleep",
				String(policy.timeout * 5 + 30),
			]);
			if (!start.ok)
				return blocked(
					`Container could not start. Pull the image first (docker pull ${python ? pythonImage : image}) and check the resource limits.`,
				);
			if (
				!(await docker(["exec", container, "cp", "-R", "/source/.", "/work/"]))
					.ok
			)
				return blocked("Workspace copy failed");
		}
		if (
			python &&
			policy.mode === "local" &&
			!(
				await run(
					interpreter,
					["-m", "venv", venv],
					cwd,
					policy.timeout,
					environment,
				)
			).ok
		)
			return blocked("Python virtual environment unavailable");
		let pnpmEntry = "",
			pnpmUsed = "";
		if (pnpm) {
			const install = [
				"install",
				"--prefix",
				tools,
				"--no-save",
				"--no-audit",
				"--no-fund",
				"--cache",
				`${tools}/.npm`,
				`pnpm@${p.managerVersion}`,
			];
			// Root inside the container, without capabilities, so that the project's own
			// user cannot replace pnpm later.
			const asRoot = (...args: string[]) =>
				docker([
					"exec",
					"--user",
					"0",
					"-w",
					pnpmHome,
					"-e",
					`HOME=${pnpmHome}`,
					container,
					...args,
				]);
			if (policy.mode === "local") await mkdir(tools);
			const r =
				policy.mode === "docker"
					? await asRoot("npm", ...install)
					: await run(
							process.execPath,
							[npmCli(), ...install],
							tools,
							policy.timeout,
							environment,
						);
			if (!r.ok) {
				if (!/\b(?:ETARGET|E404)\b/.test(r.text))
					return blocked(`pnpm ${p.managerVersion} could not be downloaded`);
				// The project asks for a release that does not exist: its own mistake.
				return stages.map((s, i) => ({
					...s,
					status: i ? ("BLOCKED" as const) : ("FAILED" as const),
					failure: i ? undefined : ("install_failure" as const),
					evidence: i
						? "Installation failed"
						: `pnpm ${p.managerVersion} does not exist`,
				}));
			}
			if (policy.mode === "docker") {
				await asRoot("rm", "-rf", `${pnpmHome}/.npm`);
				pnpmUsed = (await asRoot("pnpm", "--version")).text.trim();
			} else {
				// Run by Node.js directly: Windows cannot start the .cmd shim without a shell.
				const pkg = join(tools, "node_modules", "pnpm");
				pnpmEntry =
					["pnpm.mjs", "pnpm.cjs"]
						.map((f) => join(pkg, "bin", f))
						.find((f) => existsSync(f)) ?? "";
				if (!pnpmEntry) return blocked("pnpm could not be started");
				pnpmUsed = JSON.parse(
					await readFile(join(pkg, "package.json"), "utf8"),
				).version;
			}
		}
		const plan: (string[] | null)[] = python
			? [
					[
						"-m",
						"pip",
						"install",
						"--disable-pip-version-check",
						...(policy.network ? [] : ["--no-index"]),
						...(policy.mode === "docker"
							? ["--target", "/work/.packages"]
							: []),
						"-r",
						"requirements.txt",
					],
					null,
					p.testTools.includes("pytest") ? ["-m", "pytest"] : null,
				]
			: [
					pnpm
						? ["install", "--frozen-lockfile"]
						: [
								"ci",
								"--no-audit",
								"--no-fund",
								...(policy.network ? [] : ["--offline"]),
							],
					...["build", "test"].map((script) =>
						p.scripts.includes(script) ? ["run", script] : null,
					),
				];
		for (const [i, args] of plan.entries()) {
			if (!args) {
				stages[i].evidence = python
					? "No configured command"
					: "Script not found";
				continue;
			}
			stages[i].command = [bin, ...args].join(" ");
			const started = Date.now();
			const r =
				policy.mode === "docker"
					? await docker(["exec", container, bin, ...args])
					: await run(
							python ? localPython : process.execPath,
							python ? args : [pnpm ? pnpmEntry : npmCli(), ...args],
							cwd,
							policy.timeout,
							environment,
						);
			stages[i].status = r.ok ? "PASSED" : "FAILED";
			stages[i].evidence = r.detail;
			stages[i].durationMs = Date.now() - started;
			const exit = r.detail.match(/^Exit (-?\d+)$/);
			if (exit) stages[i].exitCode = Number(exit[1]);
			if (pnpm && i === 0) stages[i].evidence += ` | pnpm ${pnpmUsed}`;
			if (!r.ok) {
				stages[i].failure =
					r.detail === "Time limit exceeded"
						? "timeout"
						: (["install_failure", "build_failure", "test_failure"] as const)[
								i
							];
				stages[i].excerpt = redact(r.text, true).slice(-1200);
			}
			if (
				i === 2 &&
				r.ok &&
				/(?:# (?:skipped [1-9]|tests 0)\b|\b[1-9]\d* skipped\b|no tests (?:found|collected))/i.test(
					r.text,
				)
			) {
				stages[i].status = "NOT VERIFIED";
				stages[i].evidence = "Test output reports skipped or absent tests";
				stages[i].failure = "skipped_tests";
			}
			if (!r.ok) {
				const code = r.text.match(
					/(?:npm (?:error|ERR!) code )([A-Z][A-Z0-9_]{1,24})\b/,
				);
				if (
					code &&
					[
						"ENOENT",
						"EUSAGE",
						"ENOTCACHED",
						"ERESOLVE",
						"ETIMEDOUT",
						"ECONNREFUSED",
						"EACCES",
						"E404",
						"ELIFECYCLE",
					].includes(code[1])
				)
					stages[i].evidence += ` | npm ${code[1]}`;
				const reason = pnpm && r.text.match(/\bERR_PNPM_[A-Z_]{1,60}\b/);
				if (reason) stages[i].evidence += ` | ${reason[0]}`;
			}
			// The container seems to have run out of room. The project controls this
			// signal, so the gate only excuses it when the baseline did not pass.
			const full =
				policy.mode === "docker" &&
				!r.ok &&
				(r.detail === "Exit 137" ||
					(i === 0 && /\bENOSPC\b|No space left on device/i.test(r.text)));
			if (full) {
				for (const s of stages.slice(i)) {
					s.status = "BLOCKED";
					s.failure = "resource_limit";
					s.evidence = `Killed or out of space, most likely at the ${policy.memoryMiB} MiB container limit`;
				}
				break;
			}
			if (r.detail === "Time limit exceeded") {
				for (const s of stages.slice(i + 1)) {
					s.status = "BLOCKED";
					s.failure = "resource_limit";
					s.evidence = "Earlier command timed out";
				}
				break;
			}
			if (
				i === 0 &&
				!r.ok &&
				!policy.network &&
				/\bENOTCACHED\b|No matching distribution found|Could not find a version that satisfies/i.test(
					r.text,
				)
			) {
				// Offline by default: a dependency missing from the empty cache says nothing
				// about the repository, so this is not a failed installation.
				stages[0].status = "BLOCKED";
				stages[0].failure = "offline_dependencies";
				stages[0].excerpt = undefined;
				stages[0].evidence =
					"Dependencies are not available offline. Rerun with --network to allow installation.";
				for (const s of stages.slice(1)) {
					s.status = "BLOCKED";
					s.evidence = "Installation needs network access";
				}
				break;
			}
			if (i === 0 && !r.ok) {
				for (const s of stages.slice(1)) {
					s.status = "BLOCKED";
					s.evidence = "Installation failed";
				}
				break;
			}
			if (
				i === 0 &&
				policy.mode === "docker" &&
				policy.network &&
				!(await docker(["network", "disconnect", "bridge", container])).ok
			)
				return blocked("Could not disable network after installation");
			// The download cache takes workspace memory and is not needed again.
			if (i === 0 && policy.mode === "docker")
				await docker(["exec", container, "rm", "-rf", "/tmp/.npm"]);
		}
		return stages;
	} finally {
		if (cleanup) await docker(["rm", "-f", container]);
	}
}
function npmCli() {
	const paths = [
		join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
		join(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"),
		...(process.env.PATH ?? "")
			.split(delimiter)
			.map((p) =>
				join(
					p,
					process.platform === "win32"
						? "node_modules/npm/bin/npm-cli.js"
						: "npm",
				),
			),
	];
	for (const path of paths)
		if (existsSync(path) && realpathSync(path).endsWith("npm-cli.js"))
			return realpathSync(path);
	throw Error("npm CLI unavailable");
}
