# Verifying agent changes

Your AI says it works. This is how Forkability checks that claim with execution evidence instead of a completion message.

## Workflow

```sh
forkability baseline .     # before the agent starts: run install, build, tests and store the result
# ... the agent changes code ...
forkability verify .       # run the same checks again, compare, evaluate the gate
```

`baseline` and `verify` run in a disposable Docker container with no network by default (`--docker`). Pass `--network` to allow network for the install step only; the container is disconnected before build and tests. `--unsafe-local` runs on your machine with your permissions and is for code you trust. Pass the same flags to `verify` as to `baseline`. Execution settings are never read from the stored baseline, because a repository could ship one that asks for host execution; a different mode makes the result INCONCLUSIVE instead.

Nothing modifies, stashes or resets your working tree. Uncommitted changes are verified as they are: the report records the HEAD commit, whether the tree is dirty, and a SHA-256 fingerprint of every file that was copied into the run.

## Exit codes

| Code | Gate | Meaning |
| --- | --- | --- |
| 0 | PASS | Every required check passed and nothing regressed compared with the baseline. |
| 1 | FAIL | A required check failed, regressed, reported skipped tests, or lost its command. |
| 3 | INCONCLUSIVE | Something could not be established: a blocked check (no Docker, dependencies unavailable offline), an incomparable baseline, a changed policy, a stale baseline, a failure that already existed in the baseline, or a change that needs review. |
| 2 | ERROR | Invalid input, policy or stored baseline. |

Unknown never becomes PASS, and the numeric score never overrides a failed required check.

## What is compared

| Change | Result |
| --- | --- |
| A check passed in the baseline and fails now | Regression, gate FAIL |
| A check passed in the baseline and is not verified now (for example its script was removed) | Coverage reduced, gate FAIL |
| A check failed in the baseline and still fails | Failure that already existed. Reported, not blamed on the change. Gate INCONCLUSIVE by default (`allowPreexistingFailures`). |
| A check is blocked now (Docker unavailable, offline dependencies, timeout before it ran) | Infrastructure failure, gate INCONCLUSIVE |
| Execution mode, report format or scoring version differ | Not comparable, gate INCONCLUSIVE |
| Network, image, Node.js major version or platform differ | Listed as a limitation of the comparison |
| Test files removed, install, build or test script changed (including `pre`, `post`, `prepare` and `dependencies` scripts), test configuration changed | Review signal, gate INCONCLUSIVE by default (`onReviewSignal`) |
| Test files modified, lockfiles changed | Reported for information |

Test files are recognized by name (`test/`, `tests/`, `__tests__/`, `spec/`, `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `*_test.go`). This is a heuristic signal: a legitimate refactor can trigger it, which is why the default is "review", not "fail".

## Policy

A policy is JSON data with no expression language. It is read only from a path you pass with `--policy`, never from the repository being verified, so a change cannot relax the rules it is judged by. Its fingerprint is stored with the baseline, and a different policy at verify time makes the gate INCONCLUSIVE until a new baseline is captured.

```json
{
  "version": 1,
  "require": ["install", "build", "test"],
  "failOnRegression": true,
  "allowPreexistingFailures": true,
  "minPassed": 0,
  "onReviewSignal": "inconclusive",
  "maxBaselineAgeHours": 168
}
```

A project without a build command is reported as not applicable for `build`. A project without a test command, or one Forkability cannot execute (for example pnpm, Yarn or a workspace with several projects), is INCONCLUSIVE.

## Files

`<path>/.forkability/` holds `baseline.json`, `latest.json` (evidence format `forkability.evidence/1`), `latest-summary.json` (the compact agent-readable result), and HTML, JSON, Markdown and SVG reports. The folder contains its own `.gitignore`, so git ignores it. Symlinks in its place are refused. `--store <dir>` keeps it elsewhere.

Evidence contains statuses, commands, exit codes, durations, failure categories, file fingerprints, the install, build and test script strings from `package.json` (redacted, with a hash of the full value), runtime and environment metadata, and for failed checks a redacted excerpt of at most 1,200 characters of output. It does not contain file contents, environment variables or the absolute path of your checkout.

## Agents

### Claude Code

```sh
forkability init --agent claude          # preview
forkability init --agent claude --write  # create .mcp.json and .claude/settings.json if they do not exist
```

- **MCP server** (`.mcp.json`): tools `forkability_inspect`, `forkability_capture_baseline`, `forkability_verify` and `forkability_get_report`. Claude Code asks you to approve project MCP servers the first time.
- **Stop hook** (`.claude/settings.json`, optional): when a baseline exists, the hook verifies the current files as Claude tries to finish. If the gate fails it exits with code 2 and the reasons, which sends Claude back to work. When Claude is already continuing because of a stop hook (`stop_hook_active`), the hook lets it stop, so there is at most one correction round per stop and no loop. Without a baseline it does nothing. It runs the checks on every stop and never trusts a stored result. The hook uses Docker without network; add `--network` or `--unsafe-local` to its command if the baseline was captured that way. Remove the `Stop` entry to turn it off.

Existing files are never overwritten: `init` prints what to merge instead. Both were tested in a real headless session; see [the demo](demo/ai-verify.md).

### Codex

`forkability init --agent codex` prints the command `codex mcp add forkability -- forkability mcp`. It changes your Codex configuration, so Forkability does not run it for you. Not yet tested in a Codex session.

### Cursor

`forkability init --agent cursor --write` creates `.cursor/mcp.json` with a stdio server limited to `${workspaceFolder}`, following [Cursor's MCP documentation](https://cursor.com/docs/context/mcp). Not yet tested in Cursor.

### MCP server security

`forkability mcp` speaks MCP over stdio only; it opens no network port. It accepts paths inside the `--root` directories it was started with (default: its working directory), resolved through symlinks. Host execution through MCP is refused unless the server was started with `--allow-unsafe-local`. Timeouts are capped at 600 seconds per command and results at 16,000 characters. It exposes no shell or arbitrary command execution: it only runs the install, build and test commands declared in the project manifest. Repository files and command output are returned as data, and every tool description says so.

## Limitations

- **Not tamper-proof.** An agent with write access to your filesystem can edit `.forkability/` files, the policy file, or Forkability itself. Local reports are evidence for you, not an attestation for third parties. The fingerprints show what was verified; they do not prove that the commands ran. Review signals cover script text and test files, not every helper a script calls. For enforcement, run verification in CI with a policy the change under review cannot modify.
- **Scope.** Passing checks show that the declared install, build and test commands succeeded under the recorded conditions. They do not show that the code is correct, secure, complete or production ready, or that it does what was asked.
- **Ecosystems.** Execution supports one npm project with a lockfile or one Python project with `requirements.txt`. Other projects get static inspection only, and the gate cannot pass on static evidence.
- **Startup checks.** Starting the application and probing it are not implemented in this version.
- **Docker.** Containers share the host kernel; Docker is not an absolute security boundary. Use a disposable VM or CI runner for code you do not trust.

## GitHub Actions

The existing action scans a repository and is unchanged. Comparing a pull request with its base branch is not part of the action.
