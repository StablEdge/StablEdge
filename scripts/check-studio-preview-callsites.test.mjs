import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import {
  FORBIDDEN_COMMAND,
  RULE,
  SCAN_ROOTS,
  checkRepo,
  findCallsiteViolations,
} from "./check-studio-preview-callsites.mjs";

const RUST_CALL = "    super::preview::start(&service, root)";
const TS_CALL = "  setPreview(await startStudioPreview());";
const PY_LINE = `COMMAND = "${FORBIDDEN_COMMAND}"`;

const label = (hit) => `${hit.file}:${hit.line}:${hit.rule}`;
const hits = (file, source) => findCallsiteViolations([{ file, source }]).map(label);

test("rust preview::start is allowed in studio commands, mod and direct *_tests.rs", () => {
  for (const file of [
    "src-tauri/src/plugin_studio/commands.rs",
    "src-tauri/src/plugin_studio/mod.rs",
    "src-tauri/src/plugin_studio/preview_tests.rs",
    "src-tauri/src/plugin_studio/sweep_tests.rs",
  ]) {
    assert.deepEqual(hits(file, RUST_CALL), [], file);
  }
});

test("rust preview::start anywhere else is reported", () => {
  for (const file of [
    "src-tauri/src/plugin_studio/service.rs",
    "src-tauri/src/plugin_studio/nested/preview_tests.rs",
    "src-tauri/src/commands/plugins/workspace.rs",
    "src-tauri/src/plugin_studio_tests.rs",
  ]) {
    const expected = [`${file}:2:${RULE.RUST_START}`];
    assert.deepEqual(hits(file, `fn x() {}\n${RUST_CALL}`), expected, file);
  }
});

test("rust rule matches qualified calls but not other modules or the definition", () => {
  const file = "src-tauri/src/lib.rs";
  const expected = [`${file}:1:${RULE.RUST_START}`];
  assert.deepEqual(hits(file, "crate::plugin_studio::preview::start(a)"), expected);
  assert.deepEqual(hits(file, "global_preview::start(a)"), []);
  assert.deepEqual(hits(file, "pub(crate) fn start("), []);
});

test("windows separators are normalized before matching", () => {
  const expected = [`src-tauri/src/lib.rs:1:${RULE.RUST_START}`];
  assert.deepEqual(hits("src-tauri\\src\\plugin_studio\\commands.rs", RUST_CALL), []);
  assert.deepEqual(hits("src-tauri\\src\\lib.rs", RUST_CALL), expected);
  assert.deepEqual(hits("src\\features\\plugin-studio\\PluginStudioPanel.tsx", TS_CALL), []);
  assert.deepEqual(hits("python\\app\\skills\\x.py", PY_LINE), []);
});

test("startStudioPreview( is allowed in the studio api, panel, launcher and tests", () => {
  for (const file of [
    "src/features/plugin-studio/studioApi.ts",
    "src/features/plugin-studio/PluginStudioPanel.tsx",
    "src/features/plugin-studio/useStudioPreviewLauncher.ts",
    "src/features/plugin-studio/studioApi.test.ts",
    "src/features/plugin-studio/PluginStudioPanel.test.tsx",
    "src/features/plugin-studio/PluginStudioPanel.preview.test.tsx",
    "src/features/plugin-studio/useStudioPreviewLauncher.test.ts",
    "src/features/plugin-studio/useStudioPreviewLauncher.test.tsx",
  ]) {
    assert.deepEqual(hits(file, TS_CALL), [], file);
  }
});

test("startStudioPreview( anywhere else is reported", () => {
  for (const file of [
    "src/features/plugin-studio/StudioPreviewSurface.tsx",
    "src/features/plugin-studio/PluginStudioPanelX.test.tsx",
    "src/features/plugin-studio/nested/studioApi.ts",
    "src/features/other/studioApi.ts",
    "src/features/plugin-window/useStudioPreviewLauncher.test.ts",
  ]) {
    assert.deepEqual(hits(file, TS_CALL), [`${file}:1:${RULE.FRONTEND_START}`], file);
  }
});

test("frontend rule ignores mocks, imports and longer identifiers", () => {
  const file = "src/features/plugin-studio/StudioPreviewSurface.tsx";
  assert.deepEqual(hits(file, "  startStudioPreview: vi.fn(),"), []);
  assert.deepEqual(hits(file, 'import { startStudioPreview } from "./studioApi";'), []);
  assert.deepEqual(hits(file, "restartStudioPreview()"), []);
});

test("the preview start command name is banned in security server routes and sidecar", () => {
  for (const file of [
    "src-tauri/src/security/server/routes/plugin_workspace/mod.rs",
    "python/app/api/studio_routes.py",
    "python/app/studio/config.json",
  ]) {
    assert.deepEqual(hits(file, PY_LINE), [`${file}:1:${RULE.FORBIDDEN_COMMAND}`], file);
  }
  for (const file of [
    "python/app/skills/demo/handler.py",
    "python/appendix/x.py",
    "src-tauri/src/plugin_studio/commands.rs",
    "src/platform/commands.ts",
  ]) {
    assert.deepEqual(hits(file, PY_LINE), [], file);
  }
});

// 只清理本测试 mkdtemp 建出的夹具目录。
const fixtureRoots = [];
after(() => {
  for (const dir of fixtureRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function makeFixture(files, roots = SCAN_ROOTS) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-callsites-"));
  fixtureRoots.push(root);
  for (const dir of roots) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const [file, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), source);
  }
  return root;
}

const fileRule = (hit) => `${hit.file}:${hit.rule}`;

test("checkRepo walks every scan root and skips excluded and cache directories", () => {
  const root = makeFixture({
    "python/app/skills/demo/handler.py": PY_LINE,
    "python/app/__pycache__/x.cpython-312.pyc": PY_LINE,
    "python/app/api/routes.py": PY_LINE,
    "src-tauri/src/plugin_studio/commands.rs": RUST_CALL,
    "src-tauri/src/global_worker/install.rs": RUST_CALL,
    "src/features/plugin-studio/PluginStudioPanel.tsx": TS_CALL,
    "src/app/App.tsx": TS_CALL,
  });
  const got = checkRepo(root).violations.map(fileRule);
  assert.deepEqual(got, [
    `python/app/api/routes.py:${RULE.FORBIDDEN_COMMAND}`,
    `src-tauri/src/global_worker/install.rs:${RULE.RUST_START}`,
    `src/app/App.tsx:${RULE.FRONTEND_START}`,
  ]);
});

test("a missing scan root fails instead of passing silently", () => {
  const root = makeFixture(
    {},
    SCAN_ROOTS.filter((dir) => dir !== "python/app"),
  );
  const got = checkRepo(root).violations.map(fileRule);
  assert.deepEqual(got, [`python/app:${RULE.MISSING_ROOT}`]);
});

test("the repository passes", () => {
  assert.deepEqual(checkRepo().violations, []);
});
