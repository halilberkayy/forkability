# Forkability

[![Your AI says it works. Prove it.](docs/social-preview.png)](https://halilberkayy.github.io/forkability/)

[![CI](https://github.com/halilberkayy/forkability/actions/workflows/ci.yml/badge.svg)](https://github.com/halilberkayy/forkability/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)

**Your AI says it works. Prove it.** Forkability runs a project's own install, build and test commands in a clean container before and after an AI coding agent changes the code. It tells you what broke, what was already broken and what could not be checked. No account, no cloud, no AI API.

It also answers an older question, whether a repository still runs for someone who clones it today, with an offline HTML passport, a JSON record and an SVG badge. [Website and FAQ](https://halilberkayy.github.io/forkability/) · [Example passport](https://halilberkayy.github.io/forkability/demo/forkability-report.html)

## Install

You need Node.js 22 or newer, git, and Docker for isolated runs. The package is not on npm yet, so install it from source and keep the folder:

```sh
git clone https://github.com/halilberkayy/forkability.git
cd forkability
npm ci && npm run build
npm install -g .
docker pull node:22-bookworm-slim   # python:3.12-slim for Python projects
```

## Verify an agent's work

```sh
forkability baseline . --network   # before the agent starts
# ... Claude Code, Codex, Cursor or a person changes the code ...
forkability verify . --network     # exit 0 PASS, 1 FAIL, 3 INCONCLUSIVE, 2 ERROR
```

`--network` lets the install step download packages; build and tests always run without network. Leave it out for a project without dependencies. Output for a Vite, TypeScript and Vitest app after `a + b` became `a - b` (shortened):

```text
GATE FAIL | regressed | tree 08d2ab1cfd27
  install  PASSED        -> PASSED
  build    PASSED        -> PASSED
  test     PASSED        -> FAILED
  - Required check test failed: Exit 1.
  - Regression: test was PASSED in the baseline and is FAILED now.

[test] npm run test
 FAIL  src/add.test.ts > adds
AssertionError: expected -1 to be 5 // Object.is equality
```

A test command tells you whether it succeeded in your current environment. `verify` tells you what changed since the baseline under the same recorded conditions: a check that newly fails, a failure that already existed (not blamed on the change), a check that lost its command, a blocked run (no Docker, dependencies unavailable offline), and changes that need a human look, such as deleted test files or a test script replaced with `exit 0`. Unknown never becomes PASS.

- `forkability init --agent claude` sets up the local MCP server and an optional Stop hook that verifies before Claude Code finishes and sends failures back once. Tested in a real Claude Code session.
- `forkability mcp` is a stdio MCP server with `forkability_inspect`, `forkability_capture_baseline`, `forkability_verify` and `forkability_get_report`, usable from Codex (tested in a real `codex exec` session) and Cursor (configuration only, not yet tested).
- `forkability doctor` checks Node.js, git, Docker, the images and the baseline.

Guide, policy format, exit codes and limitations: [docs/AI_VERIFICATION.md](docs/AI_VERIFICATION.md). Real recorded run: [docs/demo/ai-verify.md](docs/demo/ai-verify.md). Passing checks do not prove the code is correct or secure, and local reports are not tamper-proof against an agent that can edit them.

## Check a repository

```sh
forkability scan .
forkability scan https://github.com/octocat/Hello-World
```

Open `forkability-output/forkability-report.html`. The default scan only reads files. Remote scans use a shallow HTTPS clone of a public GitHub repository and record its commit.

## Execution

```sh
docker pull node:22-bookworm-slim
forkability scan ./checkout --docker --timeout 120
forkability scan ./checkout --docker --network
```

Preload `python:3.12-slim` for Python projects. The execution engine never pulls an image. Fresh offline containers have no registry cache, so a project that needs remote packages is reported as BLOCKED with a hint to rerun with `--network`, not as a failed installation. With `--network`, install hooks also have network access. The runner disconnects the container before build and tests.

For trusted code on your own machine:

```sh
forkability scan tests/fixtures/working --unsafe-local --output docs/demo
```

That fixture checks JavaScript syntax and tests an addition function. Its recorded local run produced:

```text
[4] Installation: PASSED (Exit 0)
[5] Build: PASSED (Exit 0)
[6] Tests: PASSED (Exit 0)
[7] Documentation consistency: OBSERVED
VERIFIED | FORKABILITY SCORE: 100/100
```

## Supported repositories

| Evidence | Execution |
| --- | --- |
| Node package manifest, npm/pnpm/Yarn/Bun locks, scripts, declared frameworks | One unambiguous npm project with `package-lock.json`, or pnpm project (pnpm 9 to 12) with `pnpm-lock.yaml`. Runs `npm ci` or `pnpm install --frozen-lockfile`, then declared build and test scripts. pnpm needs `--network`, because pnpm itself is downloaded. |
| Python manifests, requirements, Poetry, uv and Pipenv markers | An unambiguous requirements.txt project uses pip. A pytest configuration selects tests. No implicit Python build. |
| Rust, Go, Maven/Gradle, Flutter/Dart, Composer and Ruby manifests and locks | Static inspection. |
| Multiple project directories or ecosystems | Separate evidence records. Name one project folder to execute it. Sample projects in `fixtures`, `__fixtures__` or `testdata` folders inside a project are not counted. |

The inspector checks README commands against scripts and lockfiles, collects runtime declarations, detects Docker and Make files, and compares direct environment references in project-level source files with names in .env.example. README text is never passed to a shell.

## Reports and policy

```sh
forkability scan . --format markdown --output passport
forkability report --output passport --format html
forkability badge --output passport
forkability init
forkability scan . --config ./forkability.config.json --verbose
```

The report and badge commands read the saved JSON. Markdown adds a fourth file. The badge command prints a relative image snippet. Publish the badge beside the Markdown or change its link to a location you control.

Only an explicitly named configuration file is loaded. The version is 1. The generated file requests static inspection and a 120-second timeout. Docker memoryLimit is in MiB (128 to 16384, default 4096; the workspace uses up to half of it), cpuLimit is 0.1 to 2. Use --no-network to override a trusted config. Use --help for flags. Exit 0 means the scan completed within the requested threshold, 1 means failed, blocked or below --fail-below, and 2 means invalid input or tool failure. A completed static scan can exit 0.

## Scoring

Setup earns 15 points, installation 20, build 25, tests 20, documentation 10 and environment clarity 10. Skipped, blocked and unsupported stages earn zero. Static-only results have a distinct badge and cannot exceed 35. See the [exact conditions](docs/SCORING.md).

## Security

The default policy runs no repository commands. Docker uses a disposable non-root container, read-only source snapshot and root filesystem, bounded writable tmpfs, CPU, memory, PID and time limits, dropped capabilities and no new privileges. Output of successful commands stays out of reports; a failed command adds a redacted excerpt of at most 1,200 characters. Generated HTML escapes repository text.

Local execution uses a temporary snapshot and restricted environment but retains your OS account's access. An offline package manager cannot prevent a local script opening sockets. Docker shares the host kernel. Use a disposable VM or isolated CI runner for untrusted repositories. Read the [security policy](SECURITY.md) before enabling execution or network.

## GitHub Action

Run it on pull_request with read-only permissions. Set up Node 22.12 or newer, check out the repository with persist-credentials disabled, then add this step. There is no release tag yet; pin a full commit SHA instead of `main` for anything that matters.

```yaml
- uses: halilberkayy/forkability@main
  with:
    repository: .
    static-only: 'true'
    output: forkability-output
    fail-below: '0'
```

The action builds its own CLI, scans the supplied directory, uploads the three passport files and writes a step summary. To request execution, preload the appropriate Docker image and set docker to true with static-only false. Keep workflow inputs and output paths under maintainer control. For forked PRs use disposable runners with no secrets. Never combine pull_request_target privileges with a PR checkout or local action from that checkout.

## Development

The CLI passes explicit policy into the scanner. The scanner acquires and snapshots the source, detects projects, delegates allowlisted stage commands to the execution runner, computes categories and validates the result with Zod. Renderers consume that same record.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm pack --dry-run
```

[Contributing](CONTRIBUTING.md) · [Roadmap](ROADMAP.md) · [Build record](docs/BUILD_REPORT.md) · [MIT license](LICENSE)
