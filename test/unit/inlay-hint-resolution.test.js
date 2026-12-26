const { describe, beforeEach, mock, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { resolveInlayHint } = require("../../spec/helpers/exercise-server");

describe("Swift live inlay hint resolution negotiation", () => {
  let client, hint;
  beforeEach(() => {
    hint = { position: { line: 1, character: 2 }, label: ": Int" };
    client = {
      capabilities: {},
      registrations: [],
      request: mock.fn(async () => hint),
    };
  });
  it("resolves hints when the server advertises static resolve support", async () => {
    client.capabilities.inlayHintProvider = { resolveProvider: true };
    assert.equal(await resolveInlayHint(client, hint), true);
    assert.deepEqual(
      client.request.mock.calls.map((call) => call.arguments),
      [["inlayHint/resolve", hint]],
    );
  });
  it("uses dynamically registered resolve support", async () => {
    client.capabilities.inlayHintProvider = { resolveProvider: false };
    client.registrations.push({
      method: "textDocument/inlayHint",
      registerOptions: { resolveProvider: true },
    });
    assert.equal(await resolveInlayHint(client, hint), true);
    assert.deepEqual(
      client.request.mock.calls.map((call) => call.arguments),
      [["inlayHint/resolve", hint]],
    );
  });
  it("does not request optional resolution when it is unadvertised", async () => {
    for (const provider of [undefined, false, true, {}, { resolveProvider: false }]) {
      client.capabilities.inlayHintProvider = provider;
      assert.equal(await resolveInlayHint(client, hint), false);
    }
    assert.equal(client.request.mock.callCount(), 0);
  });
  it("honours a dynamic registration that does not provide resolution", async () => {
    client.capabilities.inlayHintProvider = { resolveProvider: true };
    client.registrations.push({
      method: "textDocument/inlayHint",
      registerOptions: { resolveProvider: true },
    });
    client.registrations.push({ method: "textDocument/inlayHint" });
    assert.equal(await resolveInlayHint(client, hint), false);
    assert.equal(client.request.mock.callCount(), 0);
  });
  it("fails when an advertised resolve request rejects or returns no hint", async () => {
    client.capabilities.inlayHintProvider = { resolveProvider: true };
    const error = Object.assign(new Error("method not found: inlayHint/resolve"), { code: -32601 });
    const failure = error;
    client.request.mock.mockImplementation(async () => {
      throw failure;
    });
    await assert.rejects(resolveInlayHint(client, hint), (actual) =>
      isDeepStrictEqual(actual, error),
    );
    client.request.mock.mockImplementation(async () => null);
    await assert.rejects(resolveInlayHint(client, hint), { message: /no usable result/ });
  });
});
