# Verifying agent changes

Your AI says it works. This is how Forkability checks that claim with execution evidence instead of a completion message.

## Workflow

```sh
docker pull node:22-bookworm-slim   # once; python:3.12-slim for Python projects

forkability baseline . --network     # before the agent starts: run install, build, tests and store the result
# ... the agent changes code ...
forkability verify . --network       # run the same checks again, compare, evaluate the gate
```

`--network` lets the install step download packages. Leave it out for npm and Python projects without dependencies. pnpm projects always need it, because pnpm itself is downloaded.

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
| A check is blocked now (Docker unavailable, offline dependencies) | Infrastructure failure, gate INCONCLUSIVE |
| A check passed in the baseline and now cannot finish or start because the project hit a time, memory or workspace limit | Regression, gate FAIL |
| Execution mode, report format or scoring version differ | Not comparable, gate INCONCLUSIVE |
| Network, image, Node.js major version or platform differ | Listed as a limitation of the comparison |
| Test files removed, install, build or test script changed (including `pre`, `post`, `prepare` and `dependencies` scripts), test configuration or `pnpm-workspace.yaml` changed | Review signal, gate INCONCLUSIVE by default (`onReviewSignal`) |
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

Tests that were already skipped in the baseline make the gate INCONCLUSIVE; newly skipped tests fail it.

A project without a build command is reported as not applicable for `build`. A project without a test command, or one Forkability cannot execute (for example Yarn, Bun or a workspace with several projects), is INCONCLUSIVE.

## Files

`<path>/.forkability/` holds `baseline.json`, `latest.json` (evidence format `forkability.evidence/1`), `latest-summary.json` (the compact agent-readable result), and HTML, JSON, Markdown and SVG reports. The folder contains its own `.gitignore`, so git ignores it. Symlinks in its place are refused. `--store <dir>` keeps it elsewhere.

Evidence contains statuses, commands, exit codes, durations, failure categories, file fingerprints, the install, build and test script strings from `package.json` (redacted, with a hash of the full value), runtime and environment metadata, and for failed checks a redacted excerpt of at most 1,200 characters of output. It does not contain file contents, environment variables or the absolute path of your checkout.

## Agents

### Claude Code

```sh
forkability init --agent claude --network          # preview
forkability init --agent claude --network --write  # create .mcp.json and .claude/settings.json if they do not exist
```

- **MCP server** (`.mcp.json`): tools `forkability_inspect`, `forkability_capture_baseline`, `forkability_verify` and `forkability_get_report`. Claude Code asks you to approve project MCP servers the first time.
- **Stop hook** (`.claude/settings.json`, optional): when a baseline exists, the hook verifies the current files as Claude tries to finish. If the gate fails it exits with code 2 and the reasons, which sends Claude back to work. When Claude is already continuing because of a stop hook (`stop_hook_active`), the hook lets it stop, so there is at most one correction round per stop and no loop. Without a baseline it does nothing. It runs the checks on every stop and never trusts a stored result. When the result is INCONCLUSIVE, Claude may stop and you see the reason. The hook uses Docker without network unless its command has `--network`, which `init --network` adds. Remove the `Stop` entry to turn it off.

Existing files are never overwritten: `init` prints what to merge instead. Both were tested in a real headless session; see [the demo](demo/ai-verify.md).

### Codex

`forkability init --agent codex` prints the command `codex mcp add forkability -- forkability mcp`. It changes your Codex configuration, so Forkability does not run it for you. Verification can take minutes, so raise `tool_timeout_sec` for the server in `config.toml`. Codex asks before it runs the tool; `codex exec` cannot ask, so there the tool needs `approval_mode = "approve"` under `[mcp_servers.forkability.tools.forkability_verify]` ([Codex MCP documentation](https://developers.openai.com/codex/mcp)). Tested in a real `codex exec` session; see [the demo](demo/ai-verify.md).

### Cursor

`forkability init --agent cursor --write` creates `.cursor/mcp.json` with a stdio server limited to `${workspaceFolder}`, following [Cursor's MCP documentation](https://cursor.com/docs/context/mcp). Not yet tested in Cursor.

### MCP server security

`forkability mcp` speaks MCP over stdio only; it opens no network port. It accepts paths inside the `--root` directories it was started with (default: its working directory), resolved through symlinks. Host execution through MCP is refused unless the server was started with `--allow-unsafe-local`. Timeouts are capped at 600 seconds per command and results at 16,000 characters. It exposes no shell or arbitrary command execution: it only runs the install, build and test commands declared in the project manifest. Repository files and command output are returned as data, and every tool description says so.

## Limitations

- **Not tamper-proof.** An agent with write access to your filesystem can edit `.forkability/` files, the policy file, or Forkability itself. Local reports are evidence for you, not an attestation for third parties. The fingerprints show what was verified; they do not prove that the commands ran. Review signals cover script text and test files, not every helper a script calls. For enforcement, run verification in CI with a policy the change under review cannot modify.
- **Scope.** Passing checks show that the declared install, build and test commands succeeded under the recorded conditions. They do not show that the code is correct, secure, complete or production ready, or that it does what was asked.
- **Ecosystems.** Execution supports one npm or pnpm project with a lockfile, or one Python project with `requirements.txt`. Other projects get static inspection only, and the gate cannot pass on static evidence. The Docker image is Node.js 22 or Python 3.12 without extra system packages, so tests that need git, a browser or a database fail there, in the baseline too. So does a build that downloads something, such as Google Fonts through `next/font/google`, because the network is off after the install step.
- **pnpm.** Versions 9 to 12 are supported. Forkability installs the version named in `packageManager` or `devEngines.packageManager`, and 10.34.9 when the project names none and has a version 9 lockfile. The install check shows the version used. In Docker the project cannot change the installed pnpm. Workspaces with several packages are not executed.
- **Size.** A container has 4 GiB of memory, and the workspace, including `node_modules`, can use half of it. A container that runs full is reported as blocked. If that check passed in the baseline, it counts as a regression and fails the gate.
- **Hidden files.** Files whose name starts with a dot are not copied or fingerprinted, except recognized metadata such as `.nvmrc` and `.env.example`. A build that needs one fails here, and a change to one is not seen. This includes `.npmrc` and `.pnpmfile.cjs`; pnpm settings in `pnpm-workspace.yaml` are used.
- **Startup checks.** Starting the application and probing it are not implemented in this version.
- **Docker.** Containers share the host kernel; Docker is not an absolute security boundary. Use a disposable VM or CI runner for code you do not trust.

## GitHub Actions

The existing action scans a repository and is unchanged. Comparing a pull request with its base branch is not part of the action.
