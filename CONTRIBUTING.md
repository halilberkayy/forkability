# Contributing

Include the manifest type, command, expected result and actual result in a bug report. Remove sensitive output. Report vulnerabilities privately through the [Security tab](https://github.com/halilberkayy/forkability/security).

Use Node 22.12 or newer for development. Run npm ci, npm run typecheck, npm run lint and npm test. If your Docker daemon is active, preload node:22-bookworm-slim before testing. Add a small fixture for changes to command selection or scoring. Avoid external services in tests.

Branch from main, keep the patch focused, update Unreleased in CHANGELOG.md and describe the verification in your pull request. Follow the [Contributor Covenant](CODE_OF_CONDUCT.md).

## Release

Review the build record and CI matrix. Configure npm trusted publishing for the repository, release.yml workflow and npm-release environment. Protect release tags and require approval on the environment. The release workflow checks a v-prefixed tag against the package version, tests the package and publishes with provenance. The maintainer manages the v1 Action tag separately from npm version tags.
