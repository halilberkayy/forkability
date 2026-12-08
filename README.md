# Forkability Passport

[![Forkability Passport: make every repository prove it works](docs/social-preview.png)](https://halilberkayy.github.io/forkability/)

[![CI](https://github.com/halilberkayy/forkability/actions/workflows/ci.yml/badge.svg)](https://github.com/halilberkayy/forkability/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)

**Your AI says it works. Prove it.** Forkability records what a repository's own install, build and test commands do in a clean, offline container, before and after an AI coding agent changes it, and tells you what regressed, what was already broken and what cannot be established. It also inspects any checkout and writes an offline HTML passport, a JSON evidence record and an SVG badge. No account, no cloud, no AI API.

[Open the example passport](docs/demo/forkability-report.html) · [Read its JSON](docs/demo/forkability-report.json)

READMEs drift. The install line still says `yarn`, the test script was renamed, a dependency vanished from the registry, and nobody notices until a new contributor spends an evening on it. Forkability Passport starts from a clean clone the way that contributor would, runs only the commands the project itself declares, and writes down what happened. Website and FAQ: [halilberkayy.github.io/forkability](https://halilberkayy.github.io/forkability/).

## Verify an agent's work

```sh
forkability baseline .   # before the agent starts
# ... Claude Code, Codex, Cursor or a person changes the code ...
forkability verify .     # exit 0 PASS, 1 FAIL, 3 INCONCLUSIVE
```

```text
GATE FAIL | regressed | tree c17de40431ea (uncommitted changes)
  install  PASSED        -> PASSED
  build    PASSED        -> PASSED
  test     PASSED        -> FAILED
  - Required check test failed: Exit 1.
  - Regression: test was PASSED in the baseline and is FAILED now.
```

A test command tells you whether it succeeded in your current environment. `verify` tells you what changed since the baseline under the same recorded conditions: a check that newly fails, a failure that already existed (not blamed on the change), a check that lost its command, a blocked run (no Docker, dependencies unavailable offline), and changes that need a human look, such as deleted test files or a test script replaced with `exit 0`. Unknown never becomes PASS.

- `forkability init --agent claude` sets up the local MCP server and an optional Stop hook that verifies before Claude Code finishes and sends failures back once. Tested in a real Claude Code session.
- `forkability mcp` is a stdio MCP server with `forkability_inspect`, `forkability_capture_baseline`, `forkability_verify` and `forkability_get_report`, usable from Codex and Cursor through their MCP configuration (not yet tested in those clients).
- `forkability doctor` checks Node.js, git, Docker, the images and the baseline.

Guide, policy format, exit codes and limitations: [docs/AI_VERIFICATION.md](docs/AI_VERIFICATION.md). Real recorded run: [docs/demo/ai-verify.md](docs/demo/ai-verify.md). Passing checks do not prove the code is correct or secure, and local reports are not tamper-proof against an agent that can edit them.

## Quick start

Node.js 22 or newer is required. The package is prepared for its first release. From a source checkout, run `npm ci && npm run build`, then use `node dist/cli/index.js` in place of `forkability`.

After npm publication:

```sh
npm install -g forkability-passport
forkability scan .
npx forkability-passport scan .
forkability scan https://github.com/octocat/Hello-World
```

Open `forkability-output/forkability-report.html`. The default scan reads files. Remote scans use a shallow HTTPS clone of a public GitHub repository and record its commit.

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
| Node package manifest, npm/pnpm/Yarn/Bun locks, scripts, declared frameworks | One unambiguous npm project with a package lock. Runs npm ci, then declared build and test scripts. |
| Python manifests, requirements, Poetry, uv and Pipenv markers | An unambiguous requirements.txt project uses pip. A pytest configuration selects tests. No implicit Python build. |
| Rust, Go, Maven/Gradle, Flutter/Dart, Composer and Ruby manifests and locks | Static inspection. |
| Multiple project directories or ecosystems | Separate evidence records. No combined execution score credit. |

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

Only an explicitly named configuration file is loaded. The version is 1. The generated file requests static inspection and a 120-second timeout. Docker memoryLimit is in MiB (128 to 2048), cpuLimit is 0.1 to 2. Use --no-network to override a trusted config. Use --help for flags. Exit 0 means the scan completed within the requested threshold, 1 means failed, blocked or below --fail-below, and 2 means invalid input or tool failure. A completed static scan can exit 0.

## Scoring

Setup earns 15 points, installation 20, build 25, tests 20, documentation 10 and environment clarity 10. Skipped, blocked and unsupported stages earn zero. Static-only results have a distinct badge and cannot exceed 35. See the [exact conditions](docs/SCORING.md).

## Security

The default policy runs no repository commands. Docker uses a disposable non-root container, read-only source snapshot and root filesystem, bounded writable tmpfs, CPU, memory, PID and time limits, dropped capabilities and no new privileges. Child output is excluded from reports except for selected diagnostic codes. Generated HTML escapes repository text.

Local execution uses a temporary snapshot and restricted environment but retains your OS account's access. An offline package manager cannot prevent a local script opening sockets. Docker shares the host kernel. Use a disposable VM or isolated CI runner for untrusted repositories. Read the [security policy](SECURITY.md) before enabling execution or network.

## GitHub Action

After the v1 action tag is available, run on pull_request with read-only permissions. Set up Node 22.12 or newer, check out the repository with persist-credentials disabled, then add:

```yaml
- uses: halilberkayy/forkability@v1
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
