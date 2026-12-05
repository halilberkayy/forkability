# Scoring

Every passport uses a fixed denominator of 100. Each row earns its full weight or zero. Empty project lists earn zero. Static inspection can earn up to 35 points and always carries the STATIC INSPECTION label.

| Category | Points | Condition |
| --- | ---: | --- |
| Repository setup | 15 | Every detected project directory contains a recognized manifest and README.md. |
| Installation | 20 | The selected install command exits successfully. |
| Build | 25 | The declared build command runs successfully. |
| Tests | 20 | The selected test command exits successfully without a recognized skipped or empty test summary. |
| Documentation | 10 | Every project has a recognized README command and no detected mismatch. |
| Environment | 10 | Every project declares a recognized runtime and its discovered environment references appear in its example template. |

VERIFIED means all three execution stages passed. PARTIALLY VERIFIED means one or two passed with the remainder unverified. FAILED takes precedence if a command failed. BLOCKED means a prerequisite prevented execution. NOT VERIFIED means no supported command ran. The execution status is independent of the static points.

A score describes a snapshot, the chosen commands and the recorded policy. Test commands are controlled by the repository. A zero exit cannot establish test coverage or detect a dishonest script. Runtime range compatibility, optional environment variables, all forms of skipped test output and arbitrary shell instructions cannot be inferred reliably.
