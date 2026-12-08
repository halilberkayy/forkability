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
- Stage duration, exit code, failure category and a redacted output excerpt for failed stages.


## [0.1.0] - 2026-12-05

### Added

- Offline installs whose dependencies are not cached are reported as BLOCKED with a `--network` hint, not as failures.

- Static inspection for eight ecosystem families and nested projects.
- Explicit Docker and trusted local execution for supported command plans.
- Offline HTML, JSON, Markdown and SVG passports.
- GitHub Action, scoring guide and a generated example passport.
