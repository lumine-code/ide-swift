const { describe, mock, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { resolutionContext } = require("../../spec/helpers/server-resolution");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { removeProject } = require("../../spec/helpers/project");

describe("ide-swift adapter and distribution integrity", () => {
  let main, server, installer, bundle, adapter, edge, directory, changed, resolver;
  const configure = (name, value) => {
    changed.add(name);
    lumine.config.set(`ide-swift.${name}`, value);
  };
  const register = () => {
    edge = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return { dispose: mock.fn() };
      },
      reportMissingServer: mock.fn(),
    });
  };
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("ide-swift")).mainModule;
    server = require("../../lib/server");
    installer = require("../../lib/installer");
    bundle = require("../../lib/windows-bundle");
    changed = new Set();
    directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "ide-swift-unit-"));
    resolver = resolutionContext().resolver;
    register();
  });
  afterEach(async () => {
    edge?.dispose();
    for (const key of changed) lumine.config.unset(`ide-swift.${key}`);
    await lumine.packages.deactivatePackage("ide-swift");
    await removeProject(directory);
  });
  it("owns the service edge and registers only Swift", () => {
    assert.equal(adapter.id, "ide-swift");
    assert.deepEqual(adapter.grammarScopes, ["source.swift"]);
    assert.equal(adapter.languageId, "swift");
    assert.equal(adapter.installServer, installer.installServer);
    assert.equal(adapter.managedServer, undefined);
    assert.equal(edge.dispose.mock.callCount(), 0);
  });
  it("provides a useful tip and independent edge disposables", () => {
    const first = { dispose: mock.fn() },
      second = { dispose: mock.fn() };
    assert.equal(main.consumeIde({ registerAdapter: () => first }), first);
    assert.equal(main.consumeIde({ registerAdapter: () => second }), second);
    first.dispose();
    assert.equal(second.dispose.mock.callCount(), 0);
    assert.equal(main.provideBackgroundTips().packageName, "ide-swift");
    assert.equal(main.provideBackgroundTips().tips.length, 1);
  });
  it("preserves project indexing defaults and maps only explicit overrides", () => {
    assert.deepEqual(adapter.getInitializationOptions(), {});
    configure("backgroundIndexing", "disabled");
    assert.deepEqual(adapter.getInitializationOptions(), { backgroundIndexing: false });
    configure("backgroundIndexing", "enabled");
    assert.deepEqual(adapter.getInitializationOptions(), { backgroundIndexing: true });
  });
  it("does not invent server commands for client run/debug/test lenses", () => {
    assert.equal(adapter.isFeatureAvailable("codeLens"), false);
    assert.equal(adapter.isFeatureAvailable("typeHierarchy"), true);
    assert.equal(
      require("../../package.json").configSchema.features.properties.codeLens,
      undefined,
    );
  });
  it("reacquires the package generation after awaited unload and reload", async () => {
    const previous = main;
    edge.dispose();
    await lumine.packages.deactivatePackage("ide-swift");
    await lumine.packages.unloadPackage("ide-swift");
    lumine.packages.loadPackage("ide-swift");
    main = (await lumine.packages.activatePackage("ide-swift")).mainModule;
    installer = require("../../lib/installer");
    register();
    assert.notEqual(main, previous);
    assert.equal(adapter.installServer, installer.installServer);
  });
  it("reports an absent server through the hub", async (t) => {
    const missing = mock.fn();
    main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return edge;
      },
      reportMissingServer: missing,
    });
    t.mock.method(server, "resolveServer", async () => null);
    assert.equal(await adapter.resolveServer({ rootPath: directory }), null);
    assert.equal(missing.mock.calls[0].arguments[0], "ide-swift");
    assert.ok(missing.mock.calls[0].arguments[1].description.includes("complete Swift toolchain"));
  });
  it("uses an explicit server without reading a corrupt managed installation", async (t) => {
    t.mock.method(server, "probe", async () => {});
    t.mock.method(resolver, "findExecutables", () => {});
    const getManagedServer = mock.fn(() => {
      throw new Error("Corrupt managed record");
    });
    assert.equal(
      (
        await server.resolveServer(resolutionContext({ getManagedServer, resolver }), {
          serverPath: process.execPath,
          toolchainPath: "",
        })
      ).command,
      process.execPath,
    );
    assert.equal(resolver.findExecutables.mock.callCount(), 0);
    assert.equal(getManagedServer.mock.callCount(), 0);
    await assert.rejects(server.resolveServer(resolutionContext({ getManagedServer, resolver })), {
      message: "Corrupt managed record",
    });
  });
  it("uses an explicitly selected toolchain without reading a corrupt managed installation", async (t) => {
    const native = process.platform === "win32" ? "sourcekit-lsp.exe" : "sourcekit-lsp";
    const executable = path.join(directory, "usr", "bin", native);
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.copyFileSync(process.execPath, executable);
    fs.chmodSync(executable, 0o755);
    t.mock.method(server, "probe", async () => {});
    t.mock.method(resolver, "findExecutables", () => {});
    const getManagedServer = mock.fn(() => {
      throw new Error("Corrupt managed record");
    });
    const launch = await server.resolveServer(resolutionContext({ getManagedServer, resolver }), {
      serverPath: "",
      toolchainPath: directory,
    });
    assert.equal(launch.command, executable);
    assert.equal(launch.env.SOURCEKIT_TOOLCHAIN_PATH, directory);
    assert.equal(resolver.findExecutables.mock.callCount(), 0);
    assert.equal(getManagedServer.mock.callCount(), 0);
  });
  it("uses a managed matched-toolchain server before PATH", async (t) => {
    t.mock.method(server, "probe", async () => {});
    t.mock.method(resolver, "findExecutables", () => {});
    assert.equal(
      (
        await server.resolveServer(
          resolutionContext({
            managedServer: { binaryPath: process.execPath, version: "6.4.0" },
            resolver,
          }),
          { serverPath: "", toolchainPath: "" },
        )
      ).version,
      "6.4.0",
    );
    assert.equal(resolver.findExecutables.mock.callCount(), 0);
  });
  it("resolves Apple's launcher to the selected Xcode toolchain before probing", async (t) => {
    const selected =
      "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/sourcekit-lsp";
    t.mock.method(fs.promises, "realpath", async (file) => file);
    t.mock.method(server, "run", async () => selected);
    assert.equal(await server.resolveExecutable("/usr/bin/sourcekit-lsp", "darwin"), selected);
    assert.deepEqual(
      server.run.mock.calls.map((call) => call.arguments),
      [
        [
          "/usr/bin/xcrun",
          ["--find", "sourcekit-lsp"],
          {
            signal: undefined,
          },
        ],
      ],
    );
  });
  it("keeps native Linux executables and explicit macOS toolchains independent of xcrun", async (t) => {
    t.mock.method(fs.promises, "realpath", async (file) => file);
    t.mock.method(server, "run", () => {});
    assert.equal(
      await server.resolveExecutable("/usr/bin/sourcekit-lsp", "linux"),
      "/usr/bin/sourcekit-lsp",
    );
    const selected = path.join(directory, "usr", "bin", "sourcekit-lsp");
    assert.equal(await server.resolveExecutable(selected, "darwin"), selected);
    assert.equal(server.run.mock.callCount(), 0);
  });
  it("surfaces an unavailable selected Xcode toolchain instead of reusing its launcher", async (t) => {
    t.mock.method(fs.promises, "realpath", async (file) => file);
    const runResult = new Error("No selected Xcode toolchain");
    t.mock.method(server, "run", async () => {
      throw runResult;
    });
    await assert.rejects(server.resolveExecutable("/usr/bin/sourcekit-lsp", "darwin"), {
      message: /No selected Xcode toolchain/,
    });
    server.run.mock.mockImplementation(async () => "/usr/bin/sourcekit-lsp");
    await assert.rejects(server.resolveExecutable("/usr/bin/sourcekit-lsp", "darwin"), {
      message: /did not resolve SourceKit-LSP/,
    });
  });
  it("derives the launch environment from the resolved server's matched toolchain", async (t) => {
    const executable = path.join(directory, "usr", "bin", "sourcekit-lsp");
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.copyFileSync(process.execPath, executable);
    fs.chmodSync(executable, 0o755);
    t.mock.method(server, "resolveExecutable", async () => executable);
    const launcher = path.join(directory, "sourcekit-launcher");
    fs.writeFileSync(launcher, "launcher");
    fs.chmodSync(launcher, 0o755);
    t.mock.method(server, "probe", async () => {});
    const launch = await server.resolveServer(
      resolutionContext({ managedServer: null, resolver }),
      { serverPath: launcher, toolchainPath: "" },
    );
    assert.equal(launch.command, executable);
    assert.equal(launch.env.SOURCEKIT_TOOLCHAIN_PATH, directory);
    assert.ok(
      server.probe.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [executable, launch.env, undefined]),
      ),
    );
  });
  it("skips an unusable PATH candidate but refuses to replace an explicit invalid selection", async (t) => {
    const findExecutablesResult = [path.join(directory, "absent"), process.execPath];
    t.mock.method(resolver, "findExecutables", async () => findExecutablesResult);
    t.mock.method(server, "probe", async () => {});
    const { signal } = new AbortController();
    assert.equal(
      (
        await server.resolveServer(resolutionContext({ managedServer: null, resolver, signal }), {
          serverPath: "",
          toolchainPath: "",
        })
      ).command,
      process.execPath,
    );
    assert.deepEqual(
      resolver.findExecutables.mock.calls.map((call) => call.arguments),
      [["sourcekit-lsp", { signal }]],
    );
    await assert.rejects(
      server.resolveServer(
        resolutionContext({ managedServer: { binaryPath: process.execPath }, resolver }),
        { serverPath: path.join(directory, "absent"), toolchainPath: "" },
      ),
    );
  });
  it("probes actual server help instead of accepting any executable", async (t) => {
    t.mock.method(server, "run", async () => "Node.js v24");
    await assert.rejects(server.probe(process.execPath), { message: /not SourceKit-LSP/ });
  });
  it("preserves the caller SDKROOT and does not mutate the process environment", () => {
    const previous = process.env.SOURCEKIT_TOOLCHAIN_PATH;
    const env = server.toolchainEnvironment(process.execPath, directory, {
      PATH: "existing",
      SDKROOT: "project-sdk",
    });
    assert.equal(env.SOURCEKIT_TOOLCHAIN_PATH, directory);
    assert.equal(env.SDKROOT, undefined);
    assert.equal(process.env.SOURCEKIT_TOOLCHAIN_PATH, previous);
  });
  it("selects exact supported Linux distribution and architecture archives", () => {
    assert.ok(
      installer
        .linuxDistribution("6.4.0", 'ID=ubuntu\nVERSION_ID="24.04"\n', "x64")
        .includes("ubuntu2404/swift-6.4.0-RELEASE/swift-6.4.0-RELEASE-ubuntu24.04.tar.gz"),
    );
    assert.ok(
      installer
        .linuxDistribution("6.4.0", "ID=ubuntu\nVERSION_ID=24.04", "arm64")
        .includes("ubuntu2404-aarch64"),
    );
    assert.throws(() => installer.linuxDistribution("6.4.0", "ID=unknown\nVERSION_ID=1"), {
      message: /do not match/,
    });
    assert.throws(
      () => installer.linuxDistribution("6.4.0", "ID=ubuntu\nVERSION_ID=24.04", "ia32"),
      { message: /no Linux toolchain/ },
    );
  });
  it("requires the official WinGet installer URL and its published SHA256", () => {
    const checksum = "7".repeat(64);
    const yaml = `- Architecture: x64\n  InstallerUrl: https://download.swift.org/swift-6.4.0-release/windows10/swift-6.4.0-RELEASE/swift-6.4.0-RELEASE-windows10.exe\n  InstallerSha256: ${checksum}\n`;
    assert.equal(installer.windowsDistribution(yaml, "6.4.0", "x64").digest, `sha256:${checksum}`);
    assert.throws(
      () =>
        installer.windowsDistribution(
          yaml.replace("download.swift.org", "example.org"),
          "6.4.0",
          "x64",
        ),
      { message: /exact official/ },
    );
    assert.throws(() => installer.windowsDistribution(yaml.replace(checksum, ""), "6.4.0", "x64"), {
      message: /SHA256/,
    });
    assert.throws(() => installer.windowsDistribution(yaml, "6.4.0", "ia32"), {
      message: /no Windows/,
    });
  });
  it("reads stable toolchain releases and rejects unsupported metadata", async (t) => {
    const fetchTextResult = JSON.stringify([
      { name: "6.3.3" },
      { name: "6.4.0" },
      { name: "main-snapshot" },
    ]);
    t.mock.method(installer, "fetchText", async () => fetchTextResult);
    assert.equal(await installer.latestServerVersion(), "6.4.0");
    installer.fetchText.mock.mockImplementation(async () => "[]");
    await assert.rejects(installer.latestServerVersion(), { message: /no supported stable/ });
    await assert.rejects(
      installer.installServer({ storagePath: directory, version: "../escape", api: {} }),
      { message: /stable Swift 6.x/ },
    );
  });
  it("pins the independently published Swift release key fingerprint", () => {
    assert.equal(installer.signingFingerprint, "52bb7e3de28a71be22ec05ffef80a866b47a981f");
  });
  it(
    "verifies real binary signatures in the editor stream realm and rejects tampering and foreign keys",
    { timeout: 30000 },
    async () => {
      const openpgp = await import("openpgp");
      const generated = await openpgp.generateKey({
        type: "ecc",
        curve: "ed25519",
        userIDs: [{ name: "Swift installer regression fixture" }],
      });
      const bytes = new Uint8Array([0, 255, 13, 10, 128, 0, 65]);
      const signature = await openpgp.sign({
        message: await openpgp.createMessage({ binary: bytes }),
        signingKeys: await openpgp.readPrivateKey({ armoredKey: generated.privateKey }),
        detached: true,
      });
      const archive = path.join(directory, "signed-data.bin");
      fs.writeFileSync(archive, bytes);
      const key = await openpgp.readKey({ armoredKey: generated.publicKey });
      await installer.verifyPgpData(archive, signature, key);
      await assert.rejects(installer.verifyPgp(archive, signature, generated.publicKey), {
        message: /pinned official fingerprint/,
      });
      fs.appendFileSync(archive, new Uint8Array([1]));
      await assert.rejects(installer.verifyPgpData(archive, signature, key));
    },
  );
  it("refuses foreign metadata URLs and unsafe extraction paths", async () => {
    await assert.rejects(installer.fetchText("https://example.org/sdk"), {
      message: /Unexpected Swift/,
    });
    assert.throws(() => bundle.resolveInside(directory, "../escape"), { message: /escapes/ });
    assert.throws(() => bundle.resolveInside(directory, path.resolve(directory, "file")), {
      message: /Unsafe/,
    });
    assert.throws(() => removeProject(os.tmpdir()), { message: /unsafe/ });
  });
  it("rejects malformed PE/container metadata before extracting any payload", () => {
    assert.throws(() => bundle.containers(Buffer.alloc(64), 100), { message: /not a PE/ });
    const header = Buffer.alloc(128);
    header.writeUInt16LE(0x5a4d, 0);
    header.writeUInt32LE(500, 60);
    assert.throws(() => bundle.containers(header, 100), { message: /Invalid Swift PE/ });
  });
  it("reads embedded payload metadata as data without interpreting installer actions", () => {
    const xml =
      '<BurnManifest><Payload FilePath="cli.noasserts.msi" SourcePath="a3" Packaging="embedded" Container="WixAttachedContainer" Hash="abc"/><Payload FilePath="remote.exe" Packaging="external"/></BurnManifest>';
    assert.equal(bundle.payloads(xml).length, 1);
    assert.equal(bundle.payloads(xml)[0].FilePath, "cli.noasserts.msi");
  });
});
