const { beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {
  createProject,
  prepareProject,
  removeProject,
  position,
} = require("../../spec/helpers/project");
const { toolchainPath, liveSuite } = require("../../spec/helpers/environment");
const until = async (check, label) => {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  throw new Error(`${label} timed out`);
};
liveSuite("ide-swift real editor routing and process ownership", (getServerPath) => {
  let directory, editor, service, clientMain, previousPaths, diagnostics, edge;

  beforeEach(
    async () => {
      if (!getServerPath()) return;

      previousPaths = lumine.project.getPaths();
      directory = fs.mkdtempSync(
        path.join(fs.realpathSync.native(os.tmpdir()), "ide-swift-editor-"),
      );
      lumine.config.set("ide-swift.serverPath", getServerPath());
      lumine.config.set("ide-swift.toolchainPath", toolchainPath);
      for (const name of ["language-swift", "ide", "ide-swift"])
        await lumine.packages.activatePackage(name);
      clientMain = lumine.packages.getActivePackage("ide").mainModule;
      service = clientMain.provideIde();
      diagnostics = [];
      edge = service.onDidPublishDiagnostics((event) => diagnostics.push(event));
    },
    { timeout: 240000 },
  );
  afterEach(
    async () => {
      if (!getServerPath()) return;
      edge?.dispose();
      editor?.destroy();
      for (const name of ["ide-swift", "ide", "language-swift"])
        await lumine.packages.deactivatePackage(name);
      for (const key of ["serverPath", "toolchainPath", "features"])
        lumine.config.unset(`ide-swift.${key}`);
      lumine.project.setPaths(previousPaths);
      await lumine.fileWatchClient.settlePendingTeardown();
      await removeProject(directory);
      editor = null;
    },
    { timeout: 240000 },
  );
  const open = async (fixture) => {
    lumine.project.setPaths([directory]);
    editor = await lumine.workspace.open(fixture.filePath);
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.swift"));
    const session = await until(
      async () =>
        (await service.activeSessionsForEditor(editor)).find(
          ({ adapter }) => adapter.id === "ide-swift",
        ),
      "Swift editor session",
    );
    editor.setText(fixture.text);
    return session;
  };
  it(
    "routes real providers and applies compiler actions and UTF-16 workspace edits",
    { timeout: 240000 },
    async (t) => {
      if (!getServerPath()) return t.skip("SourceKit-LSP is unavailable.");

      const fixture = createProject(directory);
      await prepareProject(fixture, getServerPath(), toolchainPath);
      const session = await open(fixture);
      await until(
        () =>
          diagnostics.some(({ diagnostics: items }) =>
            items.some(({ message }) => message.includes("missingName")),
          ),
        "Swift compiler diagnostics",
      );
      const Point = require("lumine").Point;
      const at = (fragment, inside = 0) => {
        const p = position(editor.getText(), fragment, inside);
        return new Point(p.line, p.character);
      };
      const suggestions = await clientMain.provideAutocomplete().getSuggestions({
        editor,
        bufferPosition: at("double(value: 3)", 3),
        prefix: "dou",
        activatedManually: true,
      });
      assert.equal(
        suggestions.some((item) =>
          (item.displayText || item.text || item.snippet || "").includes("double"),
        ),
        true,
      );
      assert.ok(
        (
          await clientMain.provideContextHelp().getHelp(editor, at("double(value: 3)", 1))
        ).contents.value.includes("Returns twice"),
      );
      assert.ok(
        (
          await clientMain.provideHoverSignature().getSignature(editor, at("double(value: 3)", 14))
        ).signatures[0].label.includes("value: Int"),
      );
      const documentProvider = clientMain.provideDocumentSymbolProvider();
      const source = documentProvider
        .getDocumentSymbolSources(editor)
        .find(({ id }) => id === "ide:ide-swift");
      assert.equal(source.state, "ready");
      const symbols = await documentProvider.getDocumentSymbols(editor, { sourceId: source.id });
      assert.equal(
        symbols.some(({ name }) => name === "double(value:)"),
        true,
      );
      await until(
        async () =>
          (await clientMain.provideWorkspaceSymbolProvider().searchWorkspaceSymbols("double")).some(
            ({ name }) => name === "double(value:)",
          ),
        "Swift project symbols",
      );
      editor.setCursorBufferPosition(at("triple(value: 3)", 1));
      assert.equal(
        (await clientMain.provideDefinitionProvider().getDefinitions(editor)).some(
          ({ path: target }) => target?.toLowerCase() === fixture.supportPath.toLowerCase(),
        ),
        true,
      );
      editor.setCursorBufferPosition(at("double(value: 3)", 1));
      assert.ok(
        (await clientMain.provideFindReferences().findReferences(editor, at("double(value: 3)", 1)))
          .references.length >= 2,
      );
      assert.equal(
        (
          await clientMain.provideInlayHints().inlayHints(editor, [0, editor.getLastBufferRow()])
        ).some(({ label }) => label.includes("Int")),
        true,
      );
      assert.ok((await clientMain.provideSemanticTokens().semanticTokens(editor)).length > 0);
      assert.ok((await clientMain.provideCodeFormatFile().formatEntireFile(editor)).length > 0);
      assert.equal(session.supports("textDocument/codeLens", editor), false);
      const rename = await clientMain
        .provideRefactor()
        .rename(editor, at("double(value: 3)", 1), "twice", { dryRun: true });
      assert.equal(rename.outcome, "edits");
      const edits = [...rename.edits.values()].flat();
      assert.equal(
        await service.applyWorkspaceEdit(
          {
            changes: {
              [fixture.uri]: edits.map(({ oldRange, newText }) => ({
                range: {
                  start: { line: oldRange[0][0], character: oldRange[0][1] },
                  end: { line: oldRange[1][0], character: oldRange[1][1] },
                },
                newText,
              })),
            },
          },
          "Rename Swift symbol",
          session,
        ),
        true,
      );
      assert.ok(editor.getText().includes('"😀"; let result = Calculator.twice(value: 3)'));
      const actions = await clientMain
        .provideIntentionsList()
        .getIntentions({ textEditor: editor, bufferPosition: at("let emoji", 4) });
      const fix = actions.find(({ title }) => title.includes("Replace 'let emoji'"));
      assert.notEqual(fix, undefined);
      await fix.selected();
      assert.ok(editor.getText().includes('_ = "😀"'));
      editor.setText(editor.getText().replace("missingName()", "Calculator.twice(value: 1)"));
      await until(() => {
        const latest = diagnostics.filter(({ session: owner }) => owner === session).at(-1);
        return latest && !latest.diagnostics.some(({ message }) => message.includes("missingName"));
      }, "compiler diagnostic clearing");
    },
  );
  it(
    "honours every advertised feature gate and reattaches after awaited unload",
    { timeout: 240000 },
    async (t) => {
      if (!getServerPath()) return t.skip("SourceKit-LSP is unavailable.");

      const fixture = createProject(directory);
      await prepareProject(fixture, getServerPath(), toolchainPath);
      const session = await open(fixture);
      await until(
        () =>
          diagnostics.some(({ diagnostics: items }) =>
            items.some(({ message }) => message.includes("missingName")),
          ),
        "Swift diagnostics before gates",
      );
      for (const [feature, method] of [
        ["diagnostics", "textDocument/diagnostic"],
        ["autocomplete", "textDocument/completion"],
        ["hover", "textDocument/hover"],
        ["signature", "textDocument/signatureHelp"],
        ["definition", "textDocument/definition"],
        ["references", "textDocument/references"],
        ["symbols", "textDocument/documentSymbol"],
        ["format", "textDocument/formatting"],
        ["rename", "textDocument/rename"],
        ["codeActions", "textDocument/codeAction"],
        ["inlayHints", "textDocument/inlayHint"],
        ["semanticTokens", "textDocument/semanticTokens"],
        ["callHierarchy", "textDocument/prepareCallHierarchy"],
        ["typeHierarchy", "textDocument/prepareTypeHierarchy"],
      ]) {
        lumine.config.set(`ide-swift.features.${feature}`, false);
        assert.equal(await service.activeSessionForFeature(editor, method), null);
        lumine.config.unset(`ide-swift.features.${feature}`);
        assert.equal(await service.activeSessionForFeature(editor, method), session);
      }
      const previous = lumine.packages.getActivePackage("ide-swift").mainModule;
      await lumine.packages.deactivatePackage("ide-swift");
      await until(() => session.state === "stopped", "Swift teardown");
      assert.deepEqual(service.adaptersForEditor(editor), []);
      await lumine.packages.unloadPackage("ide-swift");
      lumine.packages.loadPackage("ide-swift");
      const pkg = await lumine.packages.activatePackage("ide-swift");
      assert.notEqual(pkg.mainModule, previous);
      const replacement = await until(
        async () =>
          (await service.activeSessionsForEditor(editor)).find(
            ({ adapter }) => adapter.id === "ide-swift",
          ),
        "Swift new generation",
      );
      assert.notEqual(replacement, session);
    },
  );
  it(
    "stops a cold SwiftPM indexing session through the actual hub and releases its project",
    { timeout: 240000 },
    async (t) => {
      if (!getServerPath()) return t.skip("SourceKit-LSP is unavailable.");

      const fixture = createProject(directory);
      const session = await open(fixture);
      await until(
        () => /Preparing|Indexing/.test(service.getLog("ide-swift")),
        "cold SwiftPM work started",
      );
      const start = Date.now();
      await service.stop(session);
      assert.equal(session.state, "stopped");
      assert.ok(Date.now() - start < 15000);
      editor.destroy();
      editor = null;
      lumine.project.setPaths(previousPaths);
      await lumine.fileWatchClient.settlePendingTeardown();
    },
  );
});
