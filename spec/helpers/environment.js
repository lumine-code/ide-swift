const { describe, before } = require("node:test");
const { findOnPath } = require("./server-resolution");
// Portable CI exercises the adapter and verifier without discovering a runner's
// preinstalled SDK. REQUIRE_SOURCEKIT always keeps the live job mandatory.
const fixtureOnly = process.env.SWIFT_FIXTURE_ONLY === "1" && !process.env.REQUIRE_SOURCEKIT;

function liveSuite(description, define) {
  if (fixtureOnly) return describe.skip(description, () => define(() => null));
  describe(description, () => {
    let serverPath;
    define(() => serverPath);
    before(async () => {
      serverPath = process.env.SWIFT_SERVER_PATH || (await findOnPath("sourcekit-lsp"));
      if (!serverPath && process.env.REQUIRE_SOURCEKIT)
        throw new Error("CI requires a real matched Swift toolchain and SourceKit-LSP.");
    });
  });
}

module.exports = {
  toolchainPath: process.env.SWIFT_TOOLCHAIN_PATH || "",
  liveSuite,
};
