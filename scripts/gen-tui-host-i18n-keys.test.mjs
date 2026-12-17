import assert from "node:assert/strict";
import test from "node:test";

import {
  collect,
  covers,
  indexKeys,
  literals,
  render,
  resolve,
} from "./gen-tui-host-i18n-keys.mjs";

const base = {
  tui: indexKeys([
    "bridge.badJson",
    "bridge.dirMissing",
    "export.user",
    "count_one",
    "count_other",
  ]),
  chat: indexKeys(["status.thinking", "worker.bg.task.running", "worker.bg.task.done"]),
  tasks: indexKeys(["engine.nodeDone", "node.delay"]),
};

const config = (extra = {}) => ({
  scan: [
    { dir: "src-tauri/src", mode: "namespaced" },
    { dir: "src-tauri/src/mobile", mode: "bare", namespace: "chat" },
  ],
  dynamicPrefixes: [],
  namespacePrefixSites: [],
  ...extra,
});

test("resolve：单键、复数基键、前缀", () => {
  assert.equal(resolve(base.tui, "bridge.badJson"), "key");
  assert.equal(resolve(base.tui, "count"), "key");
  assert.equal(resolve(base.tui, "bridge."), "prefix");
  assert.equal(resolve(base.tui, "bridge.nope"), null);
  assert.equal(resolve(undefined, "x"), null);
});

test("covers 与 build.rs 的 keeps 同口径：前缀、单键、复数变体", () => {
  assert.ok(covers(["bridge."], "bridge.badJson"));
  assert.ok(covers(["count"], "count_other"));
  assert.ok(!covers(["count"], "counter"));
  assert.ok(!covers(["bridge.bad"], "bridge.badJson"));
});

test("literals 标出 format! 的第一个参数，注释里的不算", () => {
  const found = literals('// "tui:export.user"\nlet a = format!("worker.bg.{g}"); let b = "x";');
  assert.deepEqual(
    found.map((l) => [l.value, l.format]),
    [
      ["worker.bg.{g}", true],
      ["x", false],
    ],
  );
});

test("collect：带命名空间的字面量与 bare 目录的键都收进来，不存在的键不收", () => {
  const files = {
    "src-tauri/src/a.rs":
      'const A: &str = "tui:bridge.badJson"; const B: &str = "tui:bridge.gone";',
    "src-tauri/src/mobile/v.rs": 'const S: &str = "status.thinking"; const W: &str = "not.a.key";',
  };
  const { entries, problems } = collect("/repo", config(), base, files);
  assert.deepEqual(problems, []);
  assert.deepEqual([...entries.tui], ["bridge.badJson"]);
  assert.deepEqual([...entries.chat], ["status.thinking"]);
});

test("collect：没登记的动态拼键、前缀字面量、只有命名空间的字面量都报错", () => {
  const files = {
    "src-tauri/src/mobile/n.rs": 'let k = format!("worker.bg.{group}.{status}");',
    "src-tauri/src/b.rs": 'const P: &str = "tui:bridge."; const NS: &str = "chat:";',
  };
  const { problems } = collect("/repo", config(), base, files);
  assert.equal(problems.length, 3);
  assert.ok(problems.some((p) => p.includes("worker.bg.{group}")));
  assert.ok(problems.some((p) => p.includes("tui:bridge.")));
  assert.ok(problems.some((p) => p.includes('"chat:"') || p.includes("「chat:」")));
});

test("collect：登记过的动态前缀与命名空间前缀不报错，过期登记报错", () => {
  const files = {
    "src-tauri/src/mobile/n.rs": 'let k = format!("worker.bg.{group}.{status}");',
    "src-tauri/src/b.rs": 'const NS: &str = "chat:";',
  };
  const ok = collect(
    "/repo",
    config({
      dynamicPrefixes: [{ key: "chat:worker.bg.", site: "src-tauri/src/mobile/n.rs" }],
      namespacePrefixSites: [{ file: "src-tauri/src/b.rs" }],
    }),
    base,
    files,
  );
  assert.deepEqual(ok.problems, []);
  assert.ok(ok.entries.chat.has("worker.bg."));
  const stale = collect(
    "/repo",
    config({ dynamicPrefixes: [{ key: "chat:gone.", site: "x.rs" }] }),
    base,
    {},
  );
  assert.equal(stale.problems.length, 1);
});

test("collect：数据源里的键收进来，取不到键报错", () => {
  const files = { "schema.json": '{"labelKey": "node.delay"}' };
  const source = {
    file: "schema.json",
    pattern: '"labelKey"\\s*:\\s*"([^"]+)"',
    namespace: "tasks",
  };
  const ok = collect("/repo", { scan: [], dataSources: [source] }, base, files);
  assert.deepEqual(ok.problems, []);
  assert.ok(ok.entries.tasks.has("node.delay"));
  const empty = collect("/repo", { scan: [], dataSources: [source] }, base, {
    "schema.json": "{}",
  });
  assert.equal(empty.problems.length, 1);
});

test("collect：目录数据源收 sidecar 的 @i18n 键，跳过测试文件，变量拼键要登记", () => {
  const source = {
    dir: "python/app",
    extension: ".py",
    exclude: "(^|/)test_[^/]*\\.py$",
    patterns: ["\\{PREFIX\\}([A-Za-z][\\w]*(?:\\.\\w+)+)", "@i18n:([A-Za-z]\\w*(?:\\.\\w+)+)"],
    namespace: "chat",
    dynamicPattern: "\\{PREFIX\\}\\{",
    dynamicSites: [{ file: "python/app/wait.py" }],
  };
  const files = {
    "python/app/sse.py": 'THINKING = f"{PREFIX}status.thinking"',
    "python/app/policy.py": '# 帧是 {"text": "@i18n:worker.bg.task.done:3"}',
    "python/app/wait.py": 'return f"{PREFIX}{key}"',
    "python/app/test_sse.py": 'f"{PREFIX}status.gone"',
    "python/app/notes.md": "@i18n:status.gone",
  };
  const ok = collect("/repo", { scan: [], dataSources: [source] }, base, files);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual([...ok.entries.chat].sort(), ["status.thinking", "worker.bg.task.done"]);

  const unregistered = collect("/repo", { scan: [], dataSources: [source] }, base, {
    ...files,
    "python/app/other.py": 'f"{PREFIX}{name}"',
  });
  assert.equal(unregistered.problems.length, 1);
  assert.match(unregistered.problems[0], /other\.py/);

  const stale = collect("/repo", { scan: [], dataSources: [source] }, base, {
    ...files,
    "python/app/wait.py": "return key",
  });
  assert.equal(stale.problems.length, 1);
  assert.match(stale.problems[0], /wait\.py/);

  const missing = collect("/repo", { scan: [], dataSources: [source] }, base, {
    ...files,
    "python/app/new.py": 'f"{PREFIX}status.brandNew"',
  });
  assert.deepEqual(missing.problems, [
    "python/app/new.py: 「chat:status.brandNew」在 zh-CN 里不存在",
  ]);
});

test("render：排序，前缀覆盖的单键去掉，带说明字段", () => {
  const text = render({
    tui: new Set(["bridge.badJson", "bridge.", "export.user"]),
    chat: new Set(),
  });
  const parsed = JSON.parse(text);
  assert.deepEqual(parsed.tui, ["bridge.", "export.user"]);
  assert.deepEqual(parsed.chat, []);
  assert.equal(typeof parsed["//"], "string");
  assert.ok(text.endsWith("\n"));
});
