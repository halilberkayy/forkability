import { z } from "zod";
export const config = z.strictObject({
	version: z.literal(1),
	scan: z
		.strictObject({
			static: z.boolean().optional(),
			execution: z.enum(["static", "docker"]).optional(),
			network: z.boolean().optional(),
		})
		.optional(),
	execution: z
		.strictObject({
			docker: z.boolean().optional(),
			timeout: z.number().int().min(1).max(1800).optional(),
			memoryLimit: z.number().int().min(128).max(16384).optional(),
			cpuLimit: z.number().min(0.1).max(2).optional(),
		})
		.optional(),
	report: z
		.strictObject({
			html: z.literal(true).optional(),
			json: z.literal(true).optional(),
			badge: z.literal(true).optional(),
		})
		.optional(),
});
export const project = z.object({
	path: z.string(),
	ecosystem: z.string(),
	manifest: z.string(),
	files: z.array(z.string()),
	manager: z.string(),
	managerVersion: z.string().optional(),
	scripts: z.array(z.string()),
	runtime: z.array(z.string()),
	frameworks: z.array(z.string()),
	env: z.array(z.string()),
	missingEnv: z.array(z.string()),
	testTools: z.array(z.string()),
	docs: z.array(z.string()),
	mismatches: z.array(z.string()),
});
export type Project = z.infer<typeof project>;
export const stage = z.object({
	name: z.string(),
	status: z.enum(["PASSED", "FAILED", "BLOCKED", "NOT VERIFIED"]),
	evidence: z.string(),
	command: z.string().optional(),
	durationMs: z.number().int().nonnegative().optional(),
	exitCode: z.number().int().optional(),
	failure: z
		.enum([
			"install_failure",
			"build_failure",
			"test_failure",
			"timeout",
			"skipped_tests",
			"offline_dependencies",
			"resource_limit",
		])
		.optional(),
	excerpt: z.string().max(1200).optional(),
});
export type Stage = z.infer<typeof stage>;
export const result = z.object({
	version: z.literal("0.1.0"),
	timestamp: z.iso.datetime(),
	source: z.string(),
	revision: z.string().nullable(),
	snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
	node: z.string(),
	mode: z.enum(["static", "docker", "local"]),
	network: z.boolean(),
	timeout: z.number(),
	memoryMiB: z.number(),
	cpus: z.number(),
	projects: z.array(project),
	stages: z.array(stage),
	categories: z.array(
		z.object({
			name: z.string(),
			score: z.number(),
			max: z.number(),
			status: z.string(),
			evidence: z.string(),
		}),
	),
	score: z.number().int().min(0).max(100),
	status: z.string(),
});
export type Result = z.infer<typeof result>;
