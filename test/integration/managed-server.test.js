const { beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { LiveLspClient } = require("../../spec/helpers/live-lsp-client");
const { createProject, prepareProject, removeProject } = require("../../spec/helpers/project");
const { exerciseServer } = require("../../spec/helpers/exercise-server");
const { liveSuite } = require("../../spec/helpers/environment");
liveSuite("ide-swift verified managed toolchain", (getServerPath) => {
  let directory, client, edge, managed, manager;

  beforeEach(
    async () => {
      if (!getServerPath()) return;

      directory = fs.mkdtempSync(
        path.join(fs.realpathSync.native(os.tmpdir()), "ide-swift-managed-"),
      );
      for (const name of ["ide", "ide-swift"]) await lumine.packages.activatePackage(name);
      const main = lumine.packages.getActivePackage("ide-swift").mainModule;
      edge = main.consumeIde({
        registerAdapter(adapter) {
          client = new LiveLspClient(adapter, path.join(directory, "project"));
          return { dispose() {} };
        },
        reportMissingServer() {},
      });
    },
    { timeout: 900000 },
  );
  afterEach(
    async () => {
      if (!getServerPath()) return;
      await client?.stop();
      edge?.dispose();
      managed?.dispose();
      await manager?.deactivate();
      for (const key of ["serverPath", "toolchainPath"]) lumine.config.unset(`ide-swift.${key}`);
      for (const name of ["ide-swift", "ide"]) await lumine.packages.deactivatePackage(name);
      await removeProject(directory);
    },
    { timeout: 900000 },
  );
  it(
    "verifies the complete official SDK, stages all resources and launches its real server",
    {
      timeout: 900000,
      skip:
        !process.env.CI &&
        !process.env.REQUIRE_SOURCEKIT &&
        process.env.LUMINE_TEST_MANAGED_INSTALL !== "1" &&
        "Set LUMINE_TEST_MANAGED_INSTALL=1 to download and install the Swift SDK.",
    },
    async (t) => {
      if (!getServerPath()) return t.skip("SourceKit-LSP is unavailable.");

      const clientPath = lumine.packages.getActivePackage("ide").path;
      const Managed = require(path.join(clientPath, "lib", "managed-servers"));
      const LanguageServerManager = require(
        path.join(clientPath, "lib", "language-server-manager"),
      );
      const storagePath = path.join(directory, "managed");
      manager = new LanguageServerManager();
      manager.registerAdapter(client.adapter);
      managed = new Managed(manager, { storageRoot: storagePath });
      const actual = managed.apiFor(client.adapter);
      const api = {
        downloadFile: async (url, target, options) => {
          const cached = process.env.SWIFT_INSTALLER_CACHE;
          if (
            cached &&
            process.platform === "win32" &&
            url.startsWith("https://download.swift.org/") &&
            url.endsWith(".exe")
          ) {
            assert.match(options.digest, /^sha256:[a-f0-9]{64}$/);
            await fs.promises.mkdir(path.dirname(target), { recursive: true });
            await fs.promises.copyFile(cached, target);
            const hash = crypto.createHash("sha256");
            for await (const chunk of fs.createReadStream(target)) hash.update(chunk);
            assert.equal(`sha256:${hash.digest("hex")}`, options.digest);
            return target;
          }
          return actual.downloadFile(url, target, options);
        },
        githubReleaseByTag: (...args) => actual.githubReleaseByTag(...args),
        setServerInstallationStatus: (status) => actual.setServerInstallationStatus(status),
      };
      const installer = require("../../lib/installer");
      const installed = await installer.installServer({
        storagePath,
        version: process.env.SWIFT_VERSION || "6.4.2",
        api,
      });
      assert.equal(installed.version, process.env.SWIFT_VERSION || "6.4.2");
      assert.match(installed.binaryChecksum, /^sha256:[a-f0-9]{64}$/);
      assert.equal(fs.existsSync(path.join(storagePath, "provenance", "Swift-LICENSE.txt")), true);
      if (process.platform === "win32") {
        assert.match(installed.checksum, /^sha256:/);
        assert.equal(
          fs.existsSync(path.join(storagePath, "provenance", "swift-authenticode.json")),
          true,
        );
        assert.equal(
          fs.existsSync(
            path.join(
              storagePath,
              "sdk",
              "SourceDir",
              "LocalApp",
              "Programs",
              "Swift",
              "Platforms",
            ),
          ),
          true,
        );
      } else if (process.platform === "linux")
        assert.equal(installed.signingFingerprint, installer.signingFingerprint);
      const binaryPath = path.join(storagePath, installed.binary);
      const fixture = createProject(path.join(directory, "project"));
      await prepareProject(fixture, binaryPath);
      lumine.config.set("ide-swift.serverPath", "");
      lumine.config.set("ide-swift.toolchainPath", "");
      await client.start({ binaryPath, version: installed.version });
      const covered = await exerciseServer(client, fixture);
      assert.ok(covered.includes("module definition"));
      assert.ok(covered.includes("type subtypes"));
      assert.ok(covered.includes("inlay hint resolve"));
    },
  );
});
