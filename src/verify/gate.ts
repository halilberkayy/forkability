import { z } from "zod";
import type { Comparison } from "./compare.js";
import { type CheckId, type Evidence, sha256 } from "./evidence.js";

/**
 * Verification policy. It is data, never code: there is no expression language.
 * Load it only from a path the user or CI names explicitly, so a change under
 * review cannot relax the rules it is judged by.
 */
export const policySchema = z.strictObject({
	version: z.literal(1),
	require: z
		.array(z.enum(["install", "build", "test"]))
		.default(["install", "build", "test"]),
	failOnRegression: z.boolean().default(true),
	allowPreexistingFailures: z.boolean().default(true),
	minPassed: z.number().int().min(0).max(3).default(0),
	onReviewSignal: z
		.enum(["fail", "inconclusive", "allow"])
		.default("inconclusive"),
	maxBaselineAgeHours: z.number().int().min(1).max(8760).default(168),
});
export type Policy = z.infer<typeof policySchema>;
export const defaultPolicy = (): Policy => policySchema.parse({ version: 1 });
export const policyFingerprint = (p: Policy) => sha256(JSON.stringify(p));

export type GateResult = {
	gate: "PASS" | "FAIL" | "INCONCLUSIVE" | "ERROR";
	reasons: string[];
};

/**
 * Evaluate the gate. Unknown never becomes PASS: anything that could not be
 * established yields INCONCLUSIVE, and a high score never overrides a failed
 * mandatory check.
 */
export function evaluate(
	policy: Policy,
	current: Evidence,
	baseline: Evidence | null,
	comparison: Comparison | null,
	now = new Date(),
): GateResult {
	const fail: string[] = [],
		unknown: string[] = [],
		notes: string[] = [];
	if (current.environment.mode === "static")
		unknown.push(
			"Static inspection executes nothing, so no check is verified.",
		);
	else if (current.coverage.executed === 0)
		unknown.push("No check was executed, so nothing is verified.");
	const prev = (id: CheckId) =>
		baseline?.checks.find((c) => c.id === id) ?? null;
	for (const id of policy.require) {
		const c = current.checks.find((x) => x.id === id);
		if (!c) {
			unknown.push(`Required check ${id} is missing from the report.`);
			continue;
		}
		const before = prev(id);
		if (c.status === "PASSED") continue;
		if (c.failure === "resource_limit" && before?.status === "PASSED") {
			fail.push(
				`Required check ${id} passed in the baseline and now stops at a limit: ${c.evidence}.`,
			);
			continue;
		}
		if (c.status === "BLOCKED") {
			unknown.push(`Required check ${id} was blocked: ${c.evidence}.`);
			continue;
		}
		if (c.status === "FAILED") {
			if (before?.status === "FAILED" && policy.allowPreexistingFailures)
				unknown.push(
					`Required check ${id} fails, as it already did in the baseline.`,
				);
			else fail.push(`Required check ${id} failed: ${c.evidence}.`);
			continue;
		}
		// NOT VERIFIED
		if (c.failure === "skipped_tests" && before?.failure === "skipped_tests")
			unknown.push(
				`Required check ${id} reports skipped or absent tests, as it already did in the baseline.`,
			);
		else if (c.failure === "skipped_tests")
			fail.push(`Required check ${id} reported skipped or absent tests.`);
		else if (
			id === "build" &&
			current.coverage.executed > 0 &&
			!c.command &&
			!before?.command
		)
			notes.push(
				`Required check ${id} does not apply: the project declares no command for it.`,
			);
		else if (!c.command && before?.command)
			fail.push(
				`Required check ${id} had a command in the baseline and has none now.`,
			);
		else unknown.push(`Required check ${id} was not verified: ${c.evidence}.`);
	}
	if (current.coverage.passed < policy.minPassed)
		fail.push(
			`Only ${current.coverage.passed} of ${current.coverage.total} checks passed; the policy needs ${policy.minPassed}.`,
		);
	if (baseline && comparison) {
		if (baseline.policy !== policyFingerprint(policy))
			unknown.push(
				"The policy differs from the one recorded with the baseline. Capture a new baseline with this policy.",
			);
		const age =
			(now.getTime() - new Date(baseline.createdAt).getTime()) / 3_600_000;
		if (age > policy.maxBaselineAgeHours)
			unknown.push(
				`The baseline is ${Math.floor(age)} hours old, older than the ${policy.maxBaselineAgeHours} hour limit.`,
			);
		if (!comparison.comparable)
			unknown.push(
				...comparison.limitations.map((l) => `Not comparable: ${l}`),
			);
		if (policy.failOnRegression)
			for (const ch of comparison.changes)
				if (ch.kind === "regression" || ch.kind === "coverage_reduced")
					fail.push(
						`Regression: ${ch.check} was ${ch.previous} in the baseline and is ${ch.current} now.`,
					);
		for (const s of comparison.integrity.filter((i) => i.review)) {
			if (policy.onReviewSignal === "fail")
				fail.push(`Needs review: ${s.detail}.`);
			else if (policy.onReviewSignal === "inconclusive")
				unknown.push(`Needs review: ${s.detail}.`);
		}
	} else notes.push("No baseline, so regressions cannot be detected.");
	if (fail.length)
		return { gate: "FAIL", reasons: [...fail, ...unknown, ...notes] };
	if (unknown.length)
		return { gate: "INCONCLUSIVE", reasons: [...unknown, ...notes] };
	return { gate: "PASS", reasons: notes };
}
