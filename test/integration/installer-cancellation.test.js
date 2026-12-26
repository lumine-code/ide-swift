const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");

describe("Swift installer cancellation ownership", () => {
  let installer, directory;
  beforeEach(async (t) => {
    const fetchResult = { ok: true, text: async () => "metadata" };
    t.mock.method(global, "fetch", async () => fetchResult);
    t.mock.method(childProcess, "execFile", (_command, _args, _options, callback) => {
      callback(new Error("Controlled process boundary"), "", "");
    });
    await lumine.packages.activatePackage("ide-swift");
    installer = require("../../lib/installer");
    directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "swift-cancel-"));
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("ide-swift");
    const temporaryRoot = fs.realpathSync.native(os.tmpdir()) + path.sep;
    if (!directory.startsWith(temporaryRoot)) throw new Error("Unexpected test directory");
    await fs.promises.rm(directory, { recursive: true, force: true });
  });
  for (const source of ["caller", "api"]) {
    it(`does no staging or metadata work after ${source} cancellation`, async (t) => {
      const controller = new AbortController();
      const reason = new Error("Swift installation cancelled");
      controller.abort(reason);
      const fetchTextResult = new Error("Controlled metadata boundary");
      t.mock.method(installer, "fetchText", async () => {
        throw fetchTextResult;
      });
      const mkdir = t.mock.method(fs.promises, "mkdir");
      await assert.rejects(
        installer.installServer({
          storagePath: path.join(directory, "stage"),
          version: "6.4.0",
          ...(source === "caller" ? { signal: controller.signal } : {}),
          api: source === "api" ? { signal: controller.signal } : {},
        }),
        (error) => isDeepStrictEqual(error, reason),
      );
      assert.equal(mkdir.mock.callCount(), 0);
      assert.equal(installer.fetchText.mock.callCount(), 0);
    });
  }
  it("uses the caller lifetime for metadata fetch and keeps a successful response", async () => {
    const controller = new AbortController();
    assert.equal(
      await installer.fetchText("https://www.swift.org/LICENSE.txt", { signal: controller.signal }),
      "metadata",
    );
    const signal = global.fetch.mock.calls.at(-1).arguments[1].signal;
    const reason = new Error("Metadata request cancelled");
    controller.abort(reason);
    assert.equal(signal.aborted, true);
    assert.equal(signal.reason, reason);
    await assert.rejects(
      installer.fetchText("https://www.swift.org/LICENSE.txt", { signal: controller.signal }),
      (error) => isDeepStrictEqual(error, reason),
    );
    assert.equal(global.fetch.mock.callCount(), 1);
  });
  it("does not start an extraction helper with an already cancelled lifetime", async () => {
    const controller = new AbortController();
    const reason = new Error("Swift extraction cancelled");
    controller.abort(reason);
    const server = require("../../lib/server");
    await assert.rejects(
      server.run("controlled-helper", [], { signal: controller.signal }),
      (error) => isDeepStrictEqual(error, reason),
    );
    assert.equal(childProcess.execFile.mock.callCount(), 0);
  });
  for (const operation of ["verifyPgp", "verifyPgpData"]) {
    it(`does not read distribution bytes when cancelled while ${operation} loads its verifier`, async (t) => {
      const controller = new AbortController();
      const reason = new Error("Swift verification cancelled");
      const source = t.mock.method(fs, "createReadStream");
      const archive = path.join(directory, "unopened.bin");
      const pending = installer[operation](
        archive,
        "Not an armored signature",
        operation === "verifyPgp" ? "Not an armored key" : {},
        { signal: controller.signal },
      );
      controller.abort(reason);
      await assert.rejects(pending, (error) => isDeepStrictEqual(error, reason));
      assert.equal(source.mock.callCount(), 0);
    });
  }
  it("does not parse certificate history when cancelled while its verifier loads", async () => {
    const controller = new AbortController();
    const reason = new Error("Swift certificate recovery cancelled");
    const key = { getFingerprint: mock.fn() };
    const pending = installer.mergeSigningKeyHistory(key, "Not an armored key", {
      signal: controller.signal,
    });
    controller.abort(reason);
    await assert.rejects(pending, (error) => isDeepStrictEqual(error, reason));
    assert.equal(key.getFingerprint.mock.callCount(), 0);
  });
  it("waits for a cancelled helper to close before retiring staging", async () => {
    const controller = new AbortController();
    const reason = new Error("Swift helper cancelled");
    const child = new EventEmitter();
    childProcess.execFile.mock.mockImplementation((_command, _args, options, callback) => {
      options.signal.addEventListener("abort", () => callback(reason, "", ""), { once: true });
      return child;
    });
    let settled = false;
    const pending = require("../../lib/server").run("controlled-helper", [], {
      signal: controller.signal,
    });
    const observed = pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    controller.abort(reason);
    try {
      await new Promise(setImmediate);
      assert.equal(settled, false);
    } finally {
      child.emit("close", null, "SIGTERM");
      await observed;
    }
    await assert.rejects(pending, (error) => isDeepStrictEqual(error, reason));
  });
});
