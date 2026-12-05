# Build record

Plan: inspect repository conventions and registry metadata, implement static inspection and scoring, add opt-in execution, generate reports, exercise the installed package, and record release checks.

## Implementation

Forkability Passport 0.1.0 provides scan, report, badge and init. Static inspection is the default. The source adapter accepts local directories and public HTTPS GitHub repositories. Reports include the remote revision when applicable, a SHA-256 fingerprint over included file paths and content hashes, tool version, host Node version, execution policy, project metadata, commands, outcomes and scoring evidence.

The checked-in example was generated with the installed package against tests/fixtures/working. Installation, syntax checking and the fixture test all exited 0. The passport scored 100/100 in trusted local mode. The same fixture earned 35/100 under static inspection.

## Architecture

| Module | Responsibility |
| --- | --- |
| src/cli | Parse flags, explicitly trusted config, command dispatch and exit codes. |
| src/core/inspect.ts | Bounded file snapshots, nested manifests, lockfiles, declared tools, environment references and README comparisons. |
| src/core/scanner.ts | Clone lifecycle, execution coordination, score calculation, schema validation and cleanup. |
| src/runners | Spawn argument arrays, restrict environment inheritance, limit runtime, isolate Docker execution and select npm or Python commands. |
| src/security | Scrub metadata before serializing. Reports omit raw process logs. |
| src/schemas | Validate configuration and saved reports with Zod. |
| src/reporters | Generate escaped offline HTML, JSON, Markdown and SVG. Replace each output file through a temporary file. |
| action.yml | Build the same CLI, run it, record a step summary and upload reports. |

The Pages source includes local Instrument Sans and JetBrains Mono fonts and licenses, favicon, sitemap, canonical URL, structured metadata and a link to the generated report. Repository files include the MIT license, contribution and security policies, Contributor Covenant 2.1, issue and PR templates, changelog, Dependabot, CI and tagged release workflows.

## Verification on 2026-12-05

Local runtime was Node v26.13.1 on macOS. Commands below were run in this checkout. Package installation used a writable temporary npm cache.

| Command or check | Observed result |
| --- | --- |
| npm run typecheck | tsc --noEmit exited 0. |
| npm run lint | Biome checked nine files with no diagnostics. |
| npm test | Built with tsc. Vitest reported 16 passed and one skipped. The skipped case was real Docker execution. The separate unavailable-daemon test passed. |
| npm pack --dry-run, npm pack --pack-destination "$tmp_verify" | Both completed. The tarball contains the compiled CLI, runtime modules, package metadata, README, scoring guide and license. |
| npm install --global --prefix "$tmp_verify/prefix" "$tmp_verify/forkability-passport-0.1.0.tgz" | Completed. The installed forkability --version printed 0.1.0. |
| forkability scan tests/fixtures/working --unsafe-local --output docs/demo | Installed executable produced the three checked-in reports and VERIFIED, 100/100. |
| forkability scan https://github.com/octocat/Hello-World | Shallow clone completed. Commit 7fd1a60b01f91b314f59955a4e4d4e80d8edf11d had no supported manifest. Static score was 0/100. |
| forkability init, scan --config, report --format markdown, badge, --help | Exercised from a temporary installation. Wrote config and Markdown, loaded JSON and printed the relative badge snippet. |
| Python local execution | An empty requirements.txt installed offline in a temporary virtual environment. Build and tests were unverified. Score was 20/100. |
| Composite Action shell step | Executed locally with the fixture and simulated runner environment files. Wrote STATIC INSPECTION, 35/100 to the summary and set the artifact-ready output. |
| File validation | Parsed workflow YAML, both SVGs, sitemap and JSON-LD. Checked title and description length. |
| npm audit --omit=dev | Registry returned zero known vulnerabilities for production dependencies at check time. |

The tests exercise repository detection, scoring, schema rejection, report regeneration, HTML escaping, metadata redaction, omitted env values and symlinks, missing env declarations, time limits, missing dependencies and scripts, and documented commands that failed.

## Known limitations

- Execution covers one unambiguous npm or requirements.txt project. Other ecosystems and multi-project roots retain static evidence. Runtime declarations are reported but do not select a matching interpreter automatically.
- README recognition is lexical. It does not interpret arbitrary shell commands or resolve general runtime constraints. Source environment matching covers direct references in project-level source files. The tool cannot prove application startup, test coverage or absence of skipped tests in every test framework.
- The snapshot omits most hidden files, symlinks and generated directories. Some legitimate builds need those inputs. Remote clones fetch the current default branch. Local hashes identify the included file paths and contents, excluding permission bits.
- Container tags can move. Host Node and selected commands are recorded, but the current report does not record immutable image digests or the full installed toolchain. A new offline install cannot use packages that are absent from its environment.
- Each report file is replaced individually. Use a separate output directory for concurrent scans.

## Security limits

The Docker runner requests a non-root UID, dropped capabilities, no new privileges, a read-only source and root filesystem, bounded writable tmpfs, PID, CPU, memory and time limits. Installation network access must be requested. Docker shares the host kernel. A networked install hook can send any included source to another service. A hostile repository can misrepresent its own test results.

Local execution has the permissions of the invoking account, including network access. Process timeouts cannot guarantee cleanup of independently detached host processes. The source tree must remain stable while copied. The git clone precedes snapshot size checks. Use an external disk quota and a disposable VM for unfamiliar sources. Review metadata before sharing, since pattern-based redaction cannot identify every private string.

## Release blockers and outstanding checks

1. The Docker CLI could not reach a daemon. Approval to start Docker Desktop failed. Run the live test on a Docker host with node:22-bookworm-slim preloaded and exercise the Python image before release.
2. Hosted CI, artifact upload, npm provenance and the six OS/runtime matrix entries require a GitHub repository and runner. Only the Action shell step and workflow syntax were exercised locally.
3. Playwright could not find its expected browser build. Approval to launch the separately installed headless Chromium failed. The source is in assets/social.html. The preview PNG and browser verification at 390px remain pending.
4. Enable GitHub private vulnerability reporting, configure Pages to serve docs, review CI and configure npm trusted publishing before tagging a release. Package publication, remote repository creation, tags, commits and pushes were outside this build.

## Follow-up verification on 2026-12-05

| Check | Result |
| --- | --- |
| Real Docker execution test with node:22-bookworm-slim and python:3.12-slim preloaded | Passed. The full suite reported 17 passed and 1 skipped; the skipped case is the unavailable-daemon test, which only runs without a daemon. |
| `scan tests/fixtures/needs-network --docker` | Installation BLOCKED with a hint to rerun with `--network` (previously reported as a failed installation). |
| `scan tests/fixtures/needs-network --docker --network` | Installation and tests PASSED, build NOT VERIFIED (no build script), PARTIALLY VERIFIED 40/100. No forkability containers were left behind. |
| Social preview | Rendered from assets/social.html to docs/social-preview.png at 1280x640. |
| Site and report at 1440 and 390 px | No console errors and no horizontal overflow. |

Change: an install that fails offline because dependencies are not cached (npm `ENOTCACHED`, pip "No matching distribution") is now BLOCKED, not FAILED, since it says nothing about the repository. Covered by the `needs-network` fixture test.
