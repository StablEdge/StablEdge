import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  CONTRIBUTION_KEYS,
  EDITOR_WRITE_PERMISSION,
  SUPPORTED_HOST_PERMISSIONS,
  WINDOW_PERMISSIONS,
  WORKSPACE_SCOPED_PERMISSIONS,
  canTargetHost,
  canonicalContributions,
  contributionCount,
} from "./plugin-manifest-contributions.mjs";

const RUST_PLUGIN_DIR = new URL("../src-tauri/src/plugin/", import.meta.url);
const rustSources = (
  await Promise.all(
    ["host_permissions.rs", "registry_permissions.rs"].map((file) =>
      readFile(new URL(file, RUST_PLUGIN_DIR), "utf8"),
    ),
  )
).join("\n");

/** 解析 Rust `const NAME: &[&str] = &[...]`，把引用的 `&str` 常量展开成字面量。 */
function rustStrArray(name) {
  const scalars = new Map(
    [...rustSources.matchAll(/const\s+([A-Z0-9_]+)\s*:\s*&str\s*=\s*"([^"]*)"\s*;/g)].map(
      (match) => [match[1], match[2]],
    ),
  );
  const body = rustSources.match(
    new RegExp(`const\\s+${name}\\s*:\\s*&\\[&str\\]\\s*=\\s*&\\[([\\s\\S]*?)\\];`),
  )?.[1];
  assert.ok(body, `Rust const ${name} not found`);
  return body
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      if (/^"[^"]*"$/.test(item)) return item.slice(1, -1);
      assert.ok(scalars.has(item), `unresolved Rust const ${item} in ${name}`);
      return scalars.get(item);
    });
}

const fixture = JSON.parse(
  await readFile(new URL("./fixtures/plugin-surface-contributions.json", import.meta.url), "utf8"),
);

function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
    .join(",")}}`;
}

test("surface contributions match the Rust serialization fixture byte for byte", () => {
  assert.equal(
    canonicalize(canonicalContributions(fixture.input)),
    canonicalize(fixture.canonical),
  );
});

test("legacy contributions without surface arrays keep their signed bytes", () => {
  const legacy = { workspaces: fixture.input.workspaces, windows: [], pages: [] };
  const canonical = canonicalContributions(legacy);
  assert.deepEqual(Object.keys(canonical), ["workspaces"]);
});

test("windows without content keep their pre-web signed bytes", () => {
  const legacyWindows = fixture.input.windows.filter((item) => item.content == null);
  const canonical = canonicalContributions({ windows: legacyWindows });
  for (const window of canonical.windows) {
    assert.equal(Object.hasOwn(window, "content"), false, window.id);
  }
  assert.equal(
    canonicalize(canonical.windows),
    canonicalize(fixture.canonical.windows.filter((item) => item.content == null)),
  );
});

test("web window content is signed verbatim and empty origin lists are dropped", () => {
  const [window] = canonicalContributions({
    windows: [
      {
        id: "w",
        title: "t",
        workspace: "main",
        chrome: "system",
        size: { width: 200, height: 200 },
        content: { kind: "web_allowlist", url: "https://a.example.com/", allowed_origins: [] },
      },
    ],
  }).windows;
  assert.deepEqual(window.content, { kind: "web_allowlist", url: "https://a.example.com/" });
});

test("windows[].launch 缺省或为 workspace 时整字段省略，window / panel 原样签名", () => {
  const base = { id: "w", title: "t", workspace: "main", size: { width: 200, height: 200 } };
  const [absent, explicitDefault, launched, panel] = canonicalContributions({
    windows: [
      base,
      { ...base, id: "w2", launch: "workspace" },
      { ...base, id: "w3", launch: "window" },
      { ...base, id: "w4", workspace: "side", launch: "panel" },
    ],
  }).windows;
  assert.equal(Object.hasOwn(absent, "launch"), false);
  assert.equal(Object.hasOwn(explicitDefault, "launch"), false);
  assert.equal(launched.launch, "window");
  assert.equal(panel.launch, "panel");
  // 夹具里同时覆盖了 launch=window（app-window）与显式默认值（docs）。
  const fixtureLaunch = Object.fromEntries(
    fixture.canonical.windows.map((item) => [item.id, item.launch ?? null]),
  );
  assert.deepEqual(fixtureLaunch, { "app-window": "window", float: null, docs: null });
});

test("host 权限清单与 Rust 常量逐项一致", () => {
  assert.deepEqual(SUPPORTED_HOST_PERMISSIONS, rustStrArray("SUPPORTED_HOST_PERMISSIONS"));
  assert.deepEqual(WORKSPACE_SCOPED_PERMISSIONS, rustStrArray("WORKSPACE_SCOPED_PERMISSIONS"));
  assert.deepEqual(WINDOW_PERMISSIONS, rustStrArray("WINDOW_PERMISSIONS"));
  assert.ok(WORKSPACE_SCOPED_PERMISSIONS.includes(EDITOR_WRITE_PERMISSION));
});

test("canTargetHost 与 Rust can_target_host 同义", () => {
  for (const permission of ["storage.kv", "storage.blob", "agent.context", "files.dialog"]) {
    assert.equal(canTargetHost(permission), true, permission);
  }
  for (const permission of ["service.invoke", "fs.source.read", "example.unknown"]) {
    assert.equal(canTargetHost(permission), false, permission);
  }
});

test("contribution key table covers all surface arrays", () => {
  for (const key of ["windows", "pages", "profile_items", "editors", "starter_cards"]) {
    assert.ok(CONTRIBUTION_KEYS.includes(key), key);
  }
});

test("示例卡与动态卡提供者：缺省字段和 null 不进签名字节，且算作贡献", () => {
  const value = {
    starter_cards: [
      {
        id: "today",
        label: "今天",
        prompt: null,
        background: { light: { color: "#FFFFFF" }, dark: null },
      },
    ],
    starter_provider: { worker: "main", method: "starter.list", refresh_seconds: null },
  };
  assert.deepEqual(canonicalContributions(value), {
    starter_cards: [{ id: "today", label: "今天", background: { light: { color: "#FFFFFF" } } }],
    starter_provider: { worker: "main", method: "starter.list" },
  });
  assert.deepEqual(canonicalContributions({ starter_provider: null }), {});
  assert.equal(
    contributionCount({ starter_provider: { worker: "main", method: "starter.list" } }),
    1,
  );
  assert.equal(contributionCount({ starter_cards: [] }), 0);
});

test("对话包裹：缺省字段和 null 不进签名字节，且算作贡献", () => {
  const value = {
    chat_chips: [
      {
        id: "weekly-report",
        title: "周报模板",
        description: null,
        content: { text: "按模板写", files: null },
        open: { kind: "none", id: null },
      },
    ],
  };
  assert.deepEqual(canonicalContributions(value), {
    chat_chips: [
      {
        id: "weekly-report",
        title: "周报模板",
        content: { text: "按模板写" },
        open: { kind: "none" },
      },
    ],
  });
  assert.equal(contributionCount(value), 1);
  assert.equal(contributionCount({ chat_chips: [] }), 0);
});
