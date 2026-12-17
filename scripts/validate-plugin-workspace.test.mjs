import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WINDOW_LAUNCH_MESSAGES, validateWindowLaunch } from "./plugin-manifest-window-launch.mjs";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./validate-plugin-workspace.mjs", import.meta.url));
const RUST_WINDOW_LAUNCH = new URL(
  "../src-tauri/src/plugin/manifest/validate_v3_window_launch.rs",
  import.meta.url,
);
const HTML = '<!doctype html><html><body><script src="./app.js"></script></body></html>\n';

/** 写一个最小 v3 插件工作区（单 workspace、无 Worker），只替换 requested_permissions。 */
async function writeWorkspace(requestedPermissions, windows) {
  const root = await mkdtemp(join(tmpdir(), "pw-validate-"));
  await mkdir(join(root, "payload", "ui"), { recursive: true });
  await writeFile(join(root, "payload", "ui", "index.html"), HTML);
  const manifest = {
    schema_version: 3,
    plugin_id: "com.example.hostperm",
    version: "1.0.0",
    contributions: {
      workspaces: [{ id: "main", entrypoint: "payload/ui/index.html" }],
      ...(windows ? { windows } : {}),
    },
    workers: [],
    requested_permissions: requestedPermissions,
    required_services: [],
    files: {
      "payload/ui/index.html": createHash("sha256").update(HTML).digest("hex"),
    },
  };
  await writeFile(join(root, "plugin.json"), JSON.stringify(manifest, null, 2));
  return root;
}

async function validate(requestedPermissions, windows) {
  const root = await writeWorkspace(requestedPermissions, windows);
  try {
    const { stdout } = await run(process.execPath, [SCRIPT, root]).catch((error) => error);
    return JSON.parse(stdout);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const workerUnknown = (result) =>
  result.errors.filter((error) => error.code === "PLUGIN_PERMISSION_WORKER_UNKNOWN");

test("storage.kv / storage.blob 可声明 worker:host（与 Rust can_target_host 一致）", async () => {
  const result = await validate([
    { permission: "storage.kv", worker: "host", optional: true },
    { permission: "storage.blob", worker: "host", optional: true },
  ]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.valid, true);
});

test("未知权限配 worker:host 仍报 PLUGIN_PERMISSION_WORKER_UNKNOWN", async () => {
  const result = await validate([
    { permission: "storage.kv", worker: "host", optional: true },
    { permission: "example.not_a_permission", worker: "host", optional: false },
  ]);
  assert.equal(result.valid, false);
  assert.deepEqual(
    workerUnknown(result).map((error) => error.path),
    ["host"],
  );
});

test("worker 指向未声明的 id 仍报 PLUGIN_PERMISSION_WORKER_UNKNOWN", async () => {
  const result = await validate([{ permission: "storage.kv", worker: "ghost", optional: true }]);
  assert.equal(result.valid, false);
  assert.deepEqual(
    workerUnknown(result).map((error) => error.path),
    ["ghost"],
  );
});

const WINDOW_PERMISSION = [{ permission: "ui.window", worker: "host", optional: false }];
const launchWindow = (id, extra = {}) => ({
  id,
  title: id,
  workspace: "main",
  size: { width: 320, height: 200 },
  ...extra,
});
const launchErrors = (result) =>
  result.errors.filter((error) => error.path.endsWith(".launch")).map((error) => error.path);

test("launch=window：单实例且每个 workspace 只有一个时通过", async () => {
  const result = await validate(WINDOW_PERMISSION, [
    launchWindow("float", { launch: "window", single_instance: true }),
    launchWindow("other"),
    launchWindow("explicit", { launch: "workspace", single_instance: false }),
  ]);
  assert.deepEqual(launchErrors(result), []);
});

test("launch=window 要求 single_instance: true", async () => {
  const result = await validate(WINDOW_PERMISSION, [
    launchWindow("float", { launch: "window", single_instance: false }),
  ]);
  assert.deepEqual(launchErrors(result), ["contributions.windows.float.launch"]);
});

test("同一 workspace 不能有两个 launch=window 的窗口", async () => {
  const result = await validate(WINDOW_PERMISSION, [
    launchWindow("a", { launch: "window" }),
    launchWindow("b", { launch: "window" }),
  ]);
  assert.deepEqual(launchErrors(result), ["contributions.windows.b.launch"]);
});

test("launch 只接受 workspace / window / panel", async () => {
  const result = await validate(WINDOW_PERMISSION, [launchWindow("a", { launch: "sidebar" })]);
  assert.deepEqual(launchErrors(result), ["contributions.windows.a.launch"]);
});

test("launch=panel：不要求单实例，同一 workspace 可以有多个", async () => {
  const result = await validate(WINDOW_PERMISSION, [
    launchWindow("a", { launch: "panel" }),
    launchWindow("b", { launch: "panel", single_instance: false }),
    launchWindow("c"),
  ]);
  assert.deepEqual(launchErrors(result), []);
});

test("同一 workspace 不能既有 window 又有 panel（报在 window 窗口上）", async () => {
  const result = await validate(WINDOW_PERMISSION, [
    launchWindow("a", { launch: "panel" }),
    launchWindow("b", { launch: "window" }),
  ]);
  assert.deepEqual(launchErrors(result), ["contributions.windows.b.launch"]);
  const conflict = result.errors.find((error) => error.path === "contributions.windows.b.launch");
  assert.equal(conflict.message, WINDOW_LAUNCH_MESSAGES.windowPanelConflict);
});

test("validateWindowLaunch：window 与 panel 分属不同 workspace 时通过", () => {
  const reported = [];
  validateWindowLaunch(
    [
      { id: "a", workspace: "main", launch: "window" },
      { id: "b", workspace: "side", launch: "panel" },
    ],
    (windowId, message) => reported.push([windowId, message]),
  );
  assert.deepEqual(reported, []);
});

test("launch 三条报错与 Rust 常量逐字一致", async () => {
  const rust = await readFile(RUST_WINDOW_LAUNCH, "utf8");
  const rustConst = (name) =>
    rust.match(new RegExp(`const\\s+${name}\\s*:\\s*&str\\s*=\\s*"([^"]*)"`))?.[1];
  assert.equal(WINDOW_LAUNCH_MESSAGES.duplicate, rustConst("LAUNCH_DUPLICATE_FIELD"));
  assert.equal(WINDOW_LAUNCH_MESSAGES.singleInstance, rustConst("LAUNCH_SINGLE_INSTANCE_FIELD"));
  assert.equal(
    WINDOW_LAUNCH_MESSAGES.windowPanelConflict,
    rustConst("LAUNCH_WINDOW_PANEL_CONFLICT_FIELD"),
  );
});
