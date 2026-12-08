#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
execFileSync(process.execPath, ["--check", process.argv[2]], { stdio: "inherit" });
