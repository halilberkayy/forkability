const test = require("node:test");
const assert = require("node:assert/strict");
const newer = require("./newer.js");
test("compares versions by number", () => {
	assert.equal(newer("1.10.0", "1.9.0"), true);
});
