import { lifecycle } from "../core/lifecycle.js";
import type { CheckId, Evidence } from "./evidence.js";

export type Outcome =
	| "improved"
	| "unchanged"
	| "regressed"
	| "inconclusive"
	| "infrastructure_failure";

export type CheckChange = {
	check: CheckId;
	previous: string;
	current: string;
	kind:
		| "regression"
		| "coverage_reduced"
		| "improvement"
		| "preexisting_failure"
		| "infrastructure"
		| "unchanged";
	category?: string;
};

export type Integrity = {
	signal:
		| "test_files_removed"
		| "test_files_modified"
		| "test_command_changed"
		| "build_command_changed"
		| "install_script_changed"
		| "test_config_changed"
		| "lockfile_changed";
	detail: string;
	review: boolean;
};

export type Comparison = {
	outcome: Outcome;
	comparable: boolean;
	sameTree: boolean;
	changes: CheckChange[];
	integrity: Integrity[];
	limitations: string[];
};

function diffKeys(a: Record<string, string>, b: Record<string, string>) {
	const removed = Object.keys(a).filter((k) => !(k in b));
	const changed = Object.keys(a).filter((k) => k in b && a[k] !== b[k]);
	const added = Object.keys(b).filter((k) => !(k in a));
	return { removed, changed, added };
}

const list = (items: string[]) =>
	items.length > 5
		? `${items.slice(0, 5).join(", ")} and ${items.length - 5} more`
		: items.join(", ");

/** Deterministic before-and-after comparison of two evidence reports. */
export function compare(baseline: Evidence, current: Evidence): Comparison {
	const limitations: string[] = [];
	let comparable = true;
	if (
		baseline.schema !== current.schema ||
		baseline.scoringVersion !== current.scoringVersion
	) {
		comparable = false;
		limitations.push(
			`Report formats differ (${baseline.schema} scoring ${baseline.scoringVersion} vs ${current.schema} scoring ${current.scoringVersion}).`,
		);
	}
	const a = baseline.environment,
		b = current.environment;
	if (a.mode !== b.mode) {
		comparable = false;
		limitations.push(`Execution mode differs: ${a.mode} vs ${b.mode}.`);
	}
	if (a.mode === "static" || b.mode === "static") {
		comparable = false;
		limitations.push(
			"A static inspection has no execution evidence to compare.",
		);
	}
	if (a.network !== b.network)
		limitations.push(
			`Network policy differs: ${a.network ? "on" : "off"} vs ${b.network ? "on" : "off"}.`,
		);
	if (a.image !== b.image)
		limitations.push(`Container image differs: ${a.image} vs ${b.image}.`);
	if (a.node.split(".")[0] !== b.node.split(".")[0])
		limitations.push(`Node.js major version differs: ${a.node} vs ${b.node}.`);
	if (a.platform !== b.platform)
		limitations.push(`Platform differs: ${a.platform} vs ${b.platform}.`);
	if (baseline.subject.source !== current.subject.source)
		limitations.push(
			`Different sources: ${baseline.subject.source} vs ${current.subject.source}.`,
		);

	const changes: CheckChange[] = current.checks.map((c) => {
		const prev =
			baseline.checks.find((p) => p.id === c.id)?.status ?? "NOT VERIFIED";
		const base = { check: c.id, previous: prev, current: c.status };
		const category = c.failure;
		// It passed within the same limits before, so exceeding them is a change.
		if (prev === "PASSED" && category === "resource_limit")
			return { ...base, kind: "regression", category };
		if (c.status === "BLOCKED" && prev !== "BLOCKED")
			return { ...base, kind: "infrastructure", category };
		if (prev === "PASSED" && c.status === "FAILED")
			return { ...base, kind: "regression", category };
		if (prev === "PASSED" && c.status === "NOT VERIFIED")
			return { ...base, kind: "coverage_reduced", category };
		if (prev === "FAILED" && c.status === "FAILED")
			return { ...base, kind: "preexisting_failure", category };
		if (prev !== "PASSED" && c.status === "PASSED")
			return { ...base, kind: "improvement" };
		return { ...base, kind: "unchanged" };
	});
	if (baseline.checks.some((c) => c.status === "BLOCKED"))
		limitations.push(
			"The baseline has blocked checks, so those checks have no reference result.",
		);

	const integrity: Integrity[] = [];
	const tests = diffKeys(baseline.inputs.testFiles, current.inputs.testFiles);
	if (tests.removed.length)
		integrity.push({
			signal: "test_files_removed",
			detail: `Test files removed since the baseline: ${list(tests.removed)}`,
			review: true,
		});
	if (tests.changed.length)
		integrity.push({
			signal: "test_files_modified",
			detail: `Test files modified since the baseline: ${list(tests.changed)}`,
			review: false,
		});
	// npm runs the pre and post scripts as part of the same command.
	for (const [names, signal] of [
		[lifecycle.test, "test_command_changed"],
		[lifecycle.build, "build_command_changed"],
		[lifecycle.install, "install_script_changed"],
	] as const)
		for (const name of names) {
			const a = baseline.inputs,
				b = current.inputs;
			if (a.scriptHashes[name] === b.scriptHashes[name]) continue;
			integrity.push({
				signal,
				detail: `The ${name} script changed from ${JSON.stringify(a.scripts[name] ?? null)} to ${JSON.stringify(b.scripts[name] ?? null)}`,
				review: true,
			});
		}
	const config = diffKeys(
		baseline.inputs.testConfig,
		current.inputs.testConfig,
	);
	if (config.removed.length + config.changed.length + config.added.length)
		integrity.push({
			signal: "test_config_changed",
			detail: `Test or pnpm configuration changed: ${list([...config.removed, ...config.changed, ...config.added])}`,
			review: true,
		});
	const locks = diffKeys(baseline.inputs.lockfiles, current.inputs.lockfiles);
	if (locks.removed.length + locks.changed.length + locks.added.length)
		integrity.push({
			signal: "lockfile_changed",
			detail: `Dependency lockfiles changed: ${list([...locks.removed, ...locks.changed, ...locks.added])}`,
			review: false,
		});

	const kinds = new Set(changes.map((c) => c.kind));
	const outcome: Outcome = !comparable
		? "inconclusive"
		: kinds.has("regression") || kinds.has("coverage_reduced")
			? "regressed"
			: kinds.has("infrastructure")
				? "infrastructure_failure"
				: kinds.has("improvement")
					? "improved"
					: "unchanged";
	return {
		outcome,
		comparable,
		sameTree: baseline.subject.tree === current.subject.tree,
		changes,
		integrity,
		limitations,
	};
}
