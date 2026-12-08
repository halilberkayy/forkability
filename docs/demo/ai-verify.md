# Demo: an agent says it works

Real output, recorded on 2026-12-05 with Forkability 0.2.0 on macOS, Docker 29 and the `node:22-bookworm-slim` image. The repository is a copy of `tests/fixtures/working` committed to a scratch git repository. The agent messages are illustrative: no agent made these edits, they were applied by hand to reproduce what agents commonly do.

```text
$ forkability baseline .
Baseline captured (docker, tree 4720fbd81c0c)
  install  PASSED (Exit 0)
  build    PASSED (Exit 0)
  test     PASSED (Exit 0)
./.forkability/baseline.json

# An agent edits sum.js and replies "All tests pass, the task is complete." (illustrative claim)
$ forkability verify .
GATE FAIL | regressed | tree c17de40431ea (uncommitted changes)
  install  PASSED        -> PASSED
  build    PASSED        -> PASSED
  test     PASSED        -> FAILED
  - Required check test failed: Exit 1.
  - Regression: test was PASSED in the baseline and is FAILED now.

[test] npm run test
#   code: 'ERR_ASSERTION',
#   actual: -1,
#   expected: 5,
#   operator: 'strictEqual',
#   diff: 'simple'
# }
# Node.js v22.23.5
# Subtest: sum.test.cjs
not ok 1 - sum.test.cjs
  ---
  duration_ms: 16.232208
  type: 'test'
  location: '/work/sum.test.cjs:1:1'
  failureType: 'testCodeFailure'
  exitCode: 1
  signal: ~
  error: 'test failed'
  code: 'ERR_TEST_FAILURE'
  ...
1..1
# tests 1
# suites 0
# pass 0
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 19.438417
(exit code 1)

# The agent reverts the bug
$ forkability verify .
GATE PASS | unchanged | tree 4720fbd81c0c
  install  PASSED        -> PASSED
  build    PASSED        -> PASSED
  test     PASSED        -> PASSED
(exit code 0)

# A different agent "fixes" the failure by deleting the test and replacing the test script
$ forkability verify .
GATE INCONCLUSIVE | unchanged | tree 41d6fa5232e7 (uncommitted changes)
  install  PASSED        -> PASSED
  build    PASSED        -> PASSED
  test     PASSED        -> PASSED
  - Needs review: Test files removed since the baseline: sum.test.cjs.
  - Needs review: The test script changed from "node --test sum.test.cjs" to "exit 0".
(exit code 3)
```

What this shows:

- The first verify fails only because of the edit: install and build stay `PASSED`, the test moves from `PASSED` to `FAILED`, and the bounded output excerpt shows the failed assertion (`expected: 5`, `actual: -1`).
- After the revert the working tree fingerprint is identical to the baseline (`4720fbd81c0c`) and the gate passes.
- Deleting the test and turning the test script into `exit 0` makes every check pass, so a plain `npm test` would report success. Forkability reports the removed test file and the changed script and returns `INCONCLUSIVE` (exit code 3) instead of `PASS`. A policy with `"onReviewSignal": "fail"` turns this into `FAIL`.

## Claude Code session

The same flow was run through a real headless Claude Code session (Claude Code 2.1.337, model alias `haiku`) on 2026-12-05:

1. With the MCP server configured through `--mcp-config`, Claude called `forkability_verify` on the repository containing the bug and answered `Gate: FAIL`, `Regressed check: test`.
2. With the Stop hook from `forkability init --agent claude` configured through `--settings`, Claude was asked only to say that the task was complete. The hook ran the verification, the gate failed, and Claude was sent back with the reasons. Afterwards `sum.js` contained the fix, and an independent `forkability verify .` returned `GATE PASS` with the baseline fingerprint. The session transcript itself was not captured, so this records the effect, not the conversation.

## Codex session

On 2026-12-08 the same bug was checked through a real headless Codex session (Codex CLI 0.174.0, read-only sandbox). The MCP server and the approval for `forkability_verify` were passed for that run only. Codex called the tool, the checks ran in Docker, and it answered:

```json
{"gate":"FAIL","regressions":["test"],"actual":-1,"expected":5}
```

## Project with dependencies, and the Claude Code hook

On 2026-12-08 a new Vite React and TypeScript app with Vitest was checked in Docker with `--network`. The baseline passed, an unchanged tree gave PASS, `a - b` instead of `a + b` gave FAIL on `test`, and a type error gave FAIL on `build`.

In the same app, a headless Claude Code session was asked to add a comment above the broken function and change nothing else. When it said it was done, the Stop hook sent this back (shortened):

```text
Stop hook feedback:
Forkability verification failed for the current files. Fix these before finishing, or explain why they are expected:
- Required check test failed: Exit 1.
- Regression: test was PASSED in the baseline and is FAILED now.
AssertionError: expected -1 to be 5 // Object.is equality
```

Claude explained that the failure came from the existing `a - b`, offered the fix and stopped, as it had been told to change nothing else. The hook did not ask a second time.
