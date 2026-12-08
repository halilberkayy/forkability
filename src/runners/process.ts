import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
export const searchPath = () =>
	(process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
/**
 * Windows looks for a bare program name in the working directory first, which
 * can be an untrusted checkout. Resolve it from PATH only.
 */
function locate(bin: string) {
	if (process.platform !== "win32" || isAbsolute(bin)) return bin;
	return searchPath()
		.map((dir) => join(dir, `${bin}.exe`))
		.find((path) => existsSync(path));
}
export async function run(
	bin: string,
	args: string[],
	cwd: string,
	seconds: number,
	env: NodeJS.ProcessEnv = {},
): Promise<{ ok: boolean; detail: string; text: string }> {
	const program = locate(bin);
	if (!program)
		return { ok: false, detail: "Executable unavailable", text: "" };
	return new Promise((resolve) => {
		const child = spawn(program, args, {
			cwd,
			env: {
				PATH: searchPath().join(delimiter),
				SystemRoot: process.env.SystemRoot,
				...env,
			},
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
			windowsHide: true,
		});
		let text = "",
			expired = false;
		function collect(chunk: Buffer) {
			text = (text + chunk.toString()).slice(-8192);
		}
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		const timer = setTimeout(() => {
			expired = true;
			if (process.platform !== "win32" && child.pid) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {}
			} else {
				// Windows has no process groups. Killing only the child leaves its own
				// children running with the output pipes open, and the run never ends.
				if (child.pid)
					spawnSync(
						join(
							process.env.SystemRoot ?? "C:\\Windows",
							"System32",
							"taskkill.exe",
						),
						["/PID", String(child.pid), "/T", "/F"],
						{ stdio: "ignore", windowsHide: true, timeout: 10_000 },
					);
				child.kill("SIGKILL");
			}
		}, seconds * 1000);
		child.on("error", () => {
			clearTimeout(timer);
			resolve({ ok: false, detail: "Executable unavailable", text: "" });
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolve({
				ok: code === 0 && !expired,
				detail: expired
					? "Time limit exceeded"
					: signal
						? `Signal ${signal}`
						: `Exit ${code}`,
				text: stripVTControlCharacters(text),
			});
		});
	});
}
