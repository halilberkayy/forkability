# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.2.x | yes |

Fixes go into the latest release only.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting instead:

1. Go to the [Security tab](https://github.com/halilberkayy/forkability/security) of this repository.
2. Choose **Report a vulnerability**.
3. Describe the problem, how to reproduce it, and the impact you see.

You should get an acknowledgement within a week. Once a fix is ready it is released together with a GitHub security advisory that credits you, unless you prefer to stay anonymous.

## What counts

Forkability Passport is a command-line tool that runs on your own machine. These are in scope:

- Forkability Passport reading or copying content from outside the scanned repository (for example through symlinks)
- Writing files outside the repository, or through symlinks
- A repository that makes Forkability Passport run a program through git config, hooks or similar
- Secret values (not just names) ending up in generated files

Problems that need an attacker who can already run commands as your user are out of scope.

## Execution boundaries

Use a trusted Docker daemon. Never pass a Docker socket, host credentials, secrets or a home directory to scanned code. Local execution is for trusted projects only. Run unfamiliar repositories inside disposable VMs with a storage quota, especially for remote clones. The snapshot limits do not limit the preceding git clone. Keep the input tree stable during copying. Do not scan directories another process can mutate concurrently.

Snapshots omit symlinks, hidden files except recognized metadata, common output and dependency directories, and common key file extensions. Review the source before opting in to installation network access. A repository can contain sensitive files under arbitrary names. Installed code can read all included source. A successful command can misrepresent what it checked.

Use a dedicated output directory controlled by your account. Inspect reports before sharing. File names, script names, project paths and declared metadata appear as evidence. For a failed command, reports include a redacted excerpt of at most 1,200 characters of its output, so a program that prints a secret in an unusual format can leak it there. Verification evidence also records redacted install, build and test script bodies. Environment values are omitted. Local execution cannot enforce Docker resource limits or network isolation. A forced host shutdown may leave temporary resources that need manual removal.
