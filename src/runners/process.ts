import { spawn } from "node:child_process";
import { delimiter, isAbsolute } from "node:path";
export async function run(
	bin: string,
	args: string[],
	cwd: string,
	seconds: number,
	env: NodeJS.ProcessEnv = {},
): Promise<{ ok: boolean; detail: string; text: string }> {
	return new Promise((resolve) => {
		const child = spawn(bin, args, {
			cwd,
			env: {
				PATH: (process.env.PATH ?? "")
					.split(delimiter)
					.filter(isAbsolute)
					.join(delimiter),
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
			} else child.kill("SIGKILL");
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
				text,
			});
		});
	});
}
