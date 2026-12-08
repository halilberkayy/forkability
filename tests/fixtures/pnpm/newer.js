const semver = require("semver");
module.exports = (a, b) => semver.gt(a, b);
