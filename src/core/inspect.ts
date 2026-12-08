import {
	readdir,
	readFile,
	lstat,
	mkdir,
	copyFile,
	open,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import type { Project } from "../schemas/result.js";
const managersByManifest: Record<string, string> = {
	"Cargo.toml": "cargo",
	"go.mod": "go",
	"pom.xml": "maven",
	"build.gradle": "gradle",
	"build.gradle.kts": "gradle",
	"pubspec.yaml": "pub",
	"composer.json": "composer",
	Gemfile: "bundler",
};
const manifests: Record<string, string[]> = {
	Node: ["package.json"],
	Python: ["pyproject.toml", "requirements.txt", "Pipfile"],
	Rust: ["Cargo.toml"],
	Go: ["go.mod"],
	Java: ["pom.xml", "build.gradle", "build.gradle.kts"],
	Flutter: ["pubspec.yaml"],
	PHP: ["composer.json"],
	Ruby: ["Gemfile"],
};
const locks: Record<string, string> = {
	"package-lock.json": "npm",
	"pnpm-lock.yaml": "pnpm",
	"yarn.lock": "yarn",
	"bun.lock": "bun",
	"bun.lockb": "bun",
};
const markers = new Set([
	...Object.values(manifests).flat(),
	...Object.keys(locks),
	"Cargo.lock",
	"go.sum",
	"gradlew",
	"pubspec.lock",
	"composer.lock",
	"Gemfile.lock",
	"poetry.lock",
	"Dockerfile",
	"docker-compose.yml",
	"compose.yaml",
	"Makefile",
	"README.md",
	"CONTRIBUTING.md",
	".nvmrc",
	".node-version",
	".python-version",
	".tool-versions",
	".env.example",
	"pytest.ini",
	"uv.lock",
	"Pipfile.lock",
	"tsconfig.json",
]);
const ignore = new Set([
	"node_modules",
	"target",
	"dist",
	"build",
	"vendor",
	"__pycache__",
	"coverage",
	"forkability-output",
]);
/** Sample projects that belong to the tests of the project above them. */
const samples = new Set(["fixtures", "__fixtures__", "testdata"]);
export async function snapshot(
	root: string,
	dest: string | null,
	files: Map<string, string> = new Map(),
) {
	const digest = createHash("sha256");
	let count = 0,
		bytes = 0;
	async function visit(dir: string, depth: number) {
		if (depth > 24) throw Error("Repository nesting limit exceeded");
		const entries = await readdir(dir, { withFileTypes: true });
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const e of entries) {
			if (++count > 30000) throw Error("Repository entry limit exceeded");
			if (
				ignore.has(e.name) ||
				(e.name.startsWith(".") && !markers.has(e.name)) ||
				/\.(?:pem|key|p12)$/i.test(e.name) ||
				e.name.startsWith("forkability-report")
			)
				continue;
			const source = join(dir, e.name),
				target = dest === null ? null : join(dest, relative(root, source));
			if (e.isDirectory()) {
				if (target) await mkdir(target);
				await visit(source, depth + 1);
			} else if (e.isFile()) {
				bytes += (await lstat(source)).size;
				if (bytes > 128 * 1024 * 1024) throw Error("Snapshot exceeds 128 MiB");
				if (target) await copyFile(source, target);
				const contents = createHash("sha256")
					.update(await readFile(target ?? source))
					.digest("hex");
				const path = relative(root, source).split("\\").join("/");
				files.set(path, contents);
				digest.update(`${JSON.stringify([path, contents])}\n`);
			}
		}
	}
	await visit(root, 0);
	return digest.digest("hex");
}
async function read(path: string) {
	if ((await lstat(path)).size > 1024 * 1024)
		throw Error("Inspection file exceeds 1 MiB");
	return readFile(path, "utf8");
}
/** Used when a project does not say which pnpm it needs. Reads lockfile version 9. */
const defaultPnpm = "10.34.9";
/**
 * The pnpm to install: an exact version, or a caret or tilde range. Undefined when
 * the project needs one that is not supported. The value reaches an npm command
 * line, so only these forms are accepted.
 */
async function pnpmVersion(
	dir: string,
	pkg: { packageManager?: unknown; devEngines?: { packageManager?: unknown } },
) {
	const supported = (v: string) =>
		/^[~^]?(?:9|1[0-2])\.\d{1,4}\.\d{1,4}$/.test(v) ? v : undefined;
	if (
		typeof pkg.packageManager === "string" &&
		pkg.packageManager.startsWith("pnpm@")
	)
		return supported(pkg.packageManager.slice(5).split("+")[0]);
	// A lockfile can be large; both values are in its first lines.
	const file = await open(join(dir, "pnpm-lock.yaml"));
	let head: string;
	try {
		const { buffer, bytesRead } = await file.read(
			Buffer.alloc(4096),
			0,
			4096,
			0,
		);
		head = buffer.toString("utf8", 0, bytesRead).replaceAll("\r\n", "\n");
	} finally {
		await file.close();
	}
	const declared = [pkg.devEngines?.packageManager]
		.flat()
		.find((m) => (m as { name?: unknown } | undefined)?.name === "pnpm") as
		| { version?: unknown }
		| undefined;
	if (typeof declared?.version === "string") {
		// pnpm records the version it chose for a range in the lockfile.
		const locked = head.match(
			/^ {6}pnpm:\n {8}specifier: (.+)\n {8}version: ([\d.]+)$/m,
		);
		return supported(
			locked?.[1].replace(/^'(.*)'$/, "$1") === declared.version
				? locked[2]
				: declared.version,
		);
	}
	return /^lockfileVersion: '?9\.\d/m.test(head) ? defaultPnpm : undefined;
}
export async function inspect(root: string) {
	const projects: Project[] = [];
	async function visit(dir: string, inProject: boolean) {
		const before = projects.length;
		const entries = await readdir(dir, { withFileTypes: true }),
			names = entries.filter((e) => e.isFile()).map((e) => e.name);
		for (const [ecosystem, options] of Object.entries(manifests)) {
			const manifest = options.find((x) => names.includes(x));
			if (!manifest) continue;
			const p: Project = {
				ecosystem,
				path: relative(root, dir).split("\\").join("/") || ".",
				manifest,
				files: names.filter((x) => markers.has(x)).sort(),
				manager: managersByManifest[manifest] ?? "undetermined",
				scripts: [],
				runtime: [],
				frameworks: [],
				env: [],
				missingEnv: [],
				testTools: [],
				docs: [],
				mismatches: [],
			};
			const runtimePatterns: Record<string, RegExp> = {
				"pyproject.toml":
					/^requires-python\s*=\s*["']([0-9<>=.!~,* ]{1,60})["']/m,
				"go.mod": /^go\s+([0-9.]+)$/m,
				"Cargo.toml": /^rust-version\s*=\s*"([0-9.]+)"/m,
			};
			if (runtimePatterns[manifest]) {
				const version = (await read(join(dir, manifest))).match(
					runtimePatterns[manifest],
				);
				if (version) p.runtime.push(`${ecosystem} ${version[1]}`);
			}
			if (ecosystem === "Node") {
				const pkg = JSON.parse(await read(join(dir, manifest)));
				p.testTools = names.filter((f) =>
					/^(?:jest|vitest|playwright)\.config\.[cm]?[jt]s$/.test(f),
				);
				const managers = [
					...new Set(
						names.filter((x) => Object.hasOwn(locks, x)).map((x) => locks[x]),
					),
				];
				p.manager =
					managers.length === 1
						? managers[0]
						: managers.length
							? "ambiguous"
							: "undetermined";
				if (p.manager === "pnpm")
					p.managerVersion = await pnpmVersion(dir, pkg);
				p.scripts = Object.keys(pkg.scripts ?? {}).filter(
					(k) => /^[\w:-]{1,64}$/.test(k) && typeof pkg.scripts[k] === "string",
				);
				if (
					typeof pkg.engines?.node === "string" &&
					/^[\dv<>=~^|x.* -]{1,64}$/.test(pkg.engines.node)
				)
					p.runtime.push(`Node ${pkg.engines.node}`);
				p.frameworks = [
					"next",
					"vue",
					"react",
					"svelte",
					"@angular/core",
				].filter(
					(k) =>
						Object.hasOwn(pkg.dependencies ?? {}, k) ||
						Object.hasOwn(pkg.devDependencies ?? {}, k),
				);
			}
			if (ecosystem === "Python") {
				const managers = [
					["uv.lock", "uv"],
					["Pipfile", "pipenv"],
					["poetry.lock", "poetry"],
					["requirements.txt", "pip"],
				].filter(([f]) => names.includes(f));
				p.manager =
					managers.length === 1
						? managers[0][1]
						: managers.length
							? "ambiguous"
							: "undetermined";
				if (
					names.includes("pytest.ini") ||
					(names.includes("pyproject.toml") &&
						/^\[tool\.pytest\.ini_options\]/m.test(
							await read(join(dir, "pyproject.toml")),
						))
				)
					p.testTools.push("pytest");
			}
			if (
				ecosystem === "Flutter" &&
				!/^[ \t]+sdk:\s*flutter\s*$/m.test(await read(join(dir, manifest)))
			)
				p.ecosystem = "Dart";
			for (const marker of [
				".nvmrc",
				".node-version",
				".python-version",
				".tool-versions",
			].filter((x) => names.includes(x))) {
				const value = (await read(join(dir, marker))).trim();
				p.runtime.push(
					/^[a-z\d. \n-]{1,80}$/i.test(value) ? `${marker} ${value}` : marker,
				);
			}
			if (names.includes(".env.example"))
				p.env = [
					...(await read(join(dir, ".env.example"))).matchAll(
						/^([A-Z_][A-Z_0-9]*)=/gm,
					),
				].map((m) => m[1]);
			for (const f of names.filter((n) => /\.(?:[cm]?[jt]sx?|py)$/.test(n))) {
				if ((await lstat(join(dir, f))).size > 1024 * 1024) continue;
				const source = await read(join(dir, f));
				for (const m of source.matchAll(
					/(?:process\.env\.|os\.environ\[["'])([A-Z_][A-Z_0-9]*)/g,
				))
					if (!p.env.includes(m[1]) && !p.missingEnv.includes(m[1]))
						p.missingEnv.push(m[1]);
			}
			if (names.includes("README.md")) {
				const doc = await read(join(dir, "README.md"));
				if (ecosystem === "Python")
					for (const m of doc.matchAll(
						/\b(?:python(?:3)? -m )?(?:pip install -r requirements\.txt|pytest)\b/g,
					)) {
						p.docs.push(m[0]);
						if (
							m[0].includes("requirements") &&
							!names.includes("requirements.txt")
						)
							p.mismatches.push("requirements.txt not found");
					}
				for (const m of doc.matchAll(
					/\bNode(?:\.js)?\s+v?(\d{1,2})(?:\.\d+)*\+?/gi,
				))
					p.docs.push(`Documented Node ${m[1]}`);
				if (doc.includes(".env.example")) {
					p.docs.push("Environment template .env.example");
					if (!names.includes(".env.example"))
						p.mismatches.push("Environment template not found");
				}

				for (const m of doc.matchAll(
					/\b(npm|pnpm|yarn|bun)\s+(?:(run)\s+)?([\w:-]+)/g,
				)) {
					if (ecosystem !== "Node") continue;
					const [, manager, run, script] = m;
					if (
						!run &&
						!["ci", "install", "build", "test", "start"].includes(script)
					)
						continue;
					const command = m[0];
					p.docs.push(command);
					if (
						ecosystem === "Node" &&
						(run || !["ci", "install"].includes(script)) &&
						!p.scripts.includes(script)
					)
						p.mismatches.push(`${command} | Script not found`);
					if (
						ecosystem === "Node" &&
						Object.values(locks).includes(p.manager) &&
						manager !== p.manager
					)
						p.mismatches.push(`${command} | Lockfile selects ${p.manager}`);
				}
			}
			projects.push(p);
		}
		const nested = inProject || projects.length > before;
		for (const e of entries.filter((e) => e.isDirectory()))
			if (!nested || !samples.has(e.name))
				await visit(join(dir, e.name), nested);
	}
	await visit(root, false);
	return projects;
}
