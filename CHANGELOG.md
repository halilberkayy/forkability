# Changelog

This file follows Keep a Changelog. Versions follow Semantic Versioning.

## [Unreleased]

## [0.2.0] - unreleased

### Added

- `baseline`, `verify` and `compare` commands: versioned evidence (`forkability.evidence/1`), before-and-after comparison, failures that already existed kept apart from regressions, and a deterministic gate (PASS, FAIL, INCONCLUSIVE) with exit codes 0, 1, 3.
- Review signals for removed test files, changed test or build scripts and changed test configuration.
- Verification policy files, read only from an explicit `--policy` path and fingerprinted with the baseline.
- Local stdio MCP server (`forkability mcp`) restricted to authorized roots.
- `init --agent claude|codex|cursor` with a Claude Code Stop hook (`forkability hook stop`) that cannot loop, and `doctor`.
- A project that cannot be executed, or has no test command, is INCONCLUSIVE.
- The Stop hook tells the user when a result is INCONCLUSIVE.
- Execution of pnpm projects (pnpm 9 to 12) with a locked install, using the pnpm version the project declares. A changed `pnpm-workspace.yaml` is a review signal, because its settings can hide a failing script.
- Stage duration, exit code, failure category and a redacted output excerpt for failed stages.

### Changed

- Containers get 4 GiB of memory by default, up to 2 CPUs and 512 processes, and a larger workspace, so projects with real dependencies fit. `memoryLimit` accepts up to 16384.
- Sample projects in `fixtures`, `__fixtures__` and `testdata` folders inside a project no longer stop it from being executed.
- A check that was not executed says why.

### Fixed

- Tools in `node_modules/.bin`, such as `tsc` or `vitest`, could not start in Docker, so most projects with dependencies failed to build.
- A container that runs out of memory or workspace is reported as BLOCKED. The gate fails only if that check passed in the baseline.
- On Windows the time limit ends the whole process tree. Before, a local command that started a hanging process never returned.
- Skipped tests are recognized in colored output, and color codes are removed from excerpts.

## [0.1.0] - 2026-12-05

### Added

- Offline installs whose dependencies are not cached are reported as BLOCKED with a `--network` hint, not as failures.

- Static inspection for eight ecosystem families and nested projects.
- Explicit Docker and trusted local execution for supported command plans.
- Offline HTML, JSON, Markdown and SVG passports.
- GitHub Action, scoring guide and a generated example passport.
