import { mkdir, rename, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Result } from "../schemas/result.js";
const esc = (v: string | number) =>
	String(v).replace(
		/[&<>"']/g,
		(c) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				c
			] ?? c,
	);
export function badge(r: Result) {
	const label = r.mode === "static" ? "Static inspection" : `${r.score}/100`;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="228" height="30" role="img" aria-label="Forkability: ${esc(label)}"><rect width="228" height="30" rx="4" fill="#102831"/><path d="M101 0v30" stroke="#e8c98a"/><g fill="#fbf4e2" font-family="sans-serif" font-size="13" text-anchor="middle"><text x="50" y="20">Forkability</text><text x="164" y="20">${esc(label)}</text></g></svg>`;
}
export function markdown(r: Result) {
	return [
		"# Forkability Passport",
		"",
		r.status,
		"",
		`Score: ${r.score}/100 (${r.mode})`,
		"",
		...r.categories.map((c) => `* ${c.name}: ${c.score}/${c.max}, ${c.status}`),
		"",
		"![Forkability](./forkability-badge.svg)",
		"",
	].join("\n");
}
export function html(r: Result) {
	const item = (label: string, value: string) =>
		`<dt>${esc(label)}</dt><dd>${esc(value || "None detected")}</dd>`;
	return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Forkability Passport | ${esc(r.source)}</title><style>*{box-sizing:border-box}body{margin:auto;max-width:62rem;padding:clamp(1rem,5vw,4rem);background:#0b1924;color:#edf6f7;font:1rem/1.55 system-ui;overflow-wrap:anywhere}body:has(#light:checked){background:#f2f6f4;color:#152933}h1{font-size:clamp(2.4rem,7vw,5rem);letter-spacing:-.06em;margin:.4em 0}header,section{padding:1.5rem 0;border-bottom:1px solid #728a91}strong{display:inline-block;border:2px solid currentColor;padding:.35em .65em;letter-spacing:.06em;color:#d9b56a}body:has(#light:checked) strong{color:#7a5a16}dt{font-weight:bold}dd{margin:0 0 1em;font-family:monospace}meter{width:100%;height:10px;-webkit-appearance:none;appearance:none;background:#152933;border:0;border-radius:2px}meter::-webkit-meter-bar{background:#152933;border:0;border-radius:2px}meter::-webkit-meter-optimum-value,meter::-webkit-meter-suboptimum-value,meter::-webkit-meter-even-less-good-value{background:#d9b56a;border-radius:2px}meter::-moz-meter-bar{background:#d9b56a}label{cursor:pointer}input:focus-visible{outline:3px solid #f76}</style><main><label><input type="checkbox" id="light"> Light paper</label><header><h1>Forkability Passport</h1><p>${esc(r.source)}</p><strong>${esc(r.status)}</strong><h2>${r.score}/100</h2><meter min="0" max="100" value="${r.score}">${r.score}</meter><p>${r.mode === "static" ? "Static evidence only. Installation, build and tests earned no execution points." : "Execution evidence applies to the inspected snapshot."}</p></header><section><h2>Execution record</h2><dl>${r.stages.map((s) => item(`${s.name} · ${s.status}`, [s.command, s.evidence].filter(Boolean).join(" | "))).join("")}</dl></section><section><h2>Score ledger</h2><dl>${r.categories.map((c) => item(`${c.name} · ${c.score}/${c.max}`, `${c.status} | ${c.evidence}`)).join("")}</dl></section><section><h2>Repository evidence</h2>${
		r.projects
			.map(
				(p) =>
					`<h3>${esc(p.ecosystem)} · ${esc(p.path)}</h3><dl>${[
						["Files", p.files],
						["Manager", [p.manager]],
						["Runtime", p.runtime],
						["Frameworks", p.frameworks],
						["Scripts", p.scripts],
						["Environment names", p.env],
						["Missing from environment template", p.missingEnv],
						["Configured tests", p.testTools],
						["Documented commands", p.docs],
						["Documentation mismatches", p.mismatches],
					]
						.map(([k, v]) => item(String(k), (v as string[]).join(", ")))
						.join("")}</dl>`,
			)
			.join("") || "No supported manifests found."
	}</section><section><h2>Reproduction record</h2><dl>${item("Issued", r.timestamp)}${item("Source revision", r.revision ?? "Local working tree")}${item("Snapshot SHA-256", r.snapshotHash)}${item("Policy", `${r.mode} | install network requested: ${r.network} | ${r.timeout}s per command | Docker: ${r.cpus} CPU, ${r.memoryMiB} MiB`)}${item("Toolchain", `Passport ${r.version} | host Node ${r.node}`)}</dl></section></main></html>`;
}
export async function write(dir: string, name: string, data: string) {
	await mkdir(dir, { recursive: true });
	const tmp = join(dir, `.${randomUUID()}`);
	try {
		await writeFile(tmp, data, { flag: "wx" });
		await rename(tmp, join(dir, name));
	} finally {
		await rm(tmp, { force: true });
	}
}
export async function reports(dir: string, r: Result, md: boolean) {
	await write(
		dir,
		"forkability-report.json",
		`${JSON.stringify(r, null, 2)}\n`,
	);
	await write(dir, "forkability-report.html", html(r));
	await write(dir, "forkability-badge.svg", badge(r));
	if (md) await write(dir, "forkability-report.md", markdown(r));
}
