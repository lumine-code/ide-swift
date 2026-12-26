const { beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LiveLspClient } = require("../../spec/helpers/live-lsp-client");
const { createProject, prepareProject, removeProject } = require("../../spec/helpers/project");
const { exerciseServer } = require("../../spec/helpers/exercise-server");
const { toolchainPath, liveSuite } = require("../../spec/helpers/environment");
liveSuite("ide-swift real SourceKit-LSP protocol", (getServerPath) => {
  let directory, client, edge;

  beforeEach(
    async () => {
      if (!getServerPath()) return;

      directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "ide-swift-live-"));
      lumine.config.set("ide-swift.serverPath", getServerPath());
      lumine.config.set("ide-swift.toolchainPath", toolchainPath);
      const main = (await lumine.packages.activatePackage("ide-swift")).mainModule;
      edge = main.consumeIde({
        registerAdapter(adapter) {
          client = new LiveLspClient(adapter, directory);
          return { dispose() {} };
        },
        reportMissingServer() {},
      });
    },
    { timeout: 240000 },
  );
  afterEach(
    async () => {
      if (!getServerPath()) return;
      await client.stop();
      edge.dispose();
      for (const key of ["serverPath", "toolchainPath"]) lumine.config.unset(`ide-swift.${key}`);
      await lumine.packages.deactivatePackage("ide-swift");
      await removeProject(directory);
    },
    { timeout: 240000 },
  );
  it(
    "serves compiler diagnostics, intelligence, module navigation, edits, hints, semantics and indexed hierarchies",
    { timeout: 240000 },
    async (t) => {
      if (!getServerPath()) return t.skip("SourceKit-LSP is unavailable.");

      const fixture = createProject(directory);
      await prepareProject(fixture, getServerPath(), toolchainPath);
      await client.start();
      const covered = await exerciseServer(client, fixture);
      assert.ok(
        [
          "diagnostics",
          "dynamic registrations",
          "completion",
          "completion resolve",
          "hover",
          "signature",
          "definition",
          "module definition",
          "references",
          "UTF-16 rename",
          "document symbols",
          "workspace symbols",
          "formatting",
          "code actions",
          "code action edits",
          "inlay hints",
          "semantic tokens",
          "incoming calls",
          "outgoing calls",
          "type subtypes",
          "type supertypes",
          "diagnostic clearing",
        ].every((expected) => covered.includes(expected)),
      );
    },
  );
});
