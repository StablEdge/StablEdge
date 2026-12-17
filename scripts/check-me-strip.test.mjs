import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  compareBaseline,
  fileStripRefs,
  isExportedTree,
  isStripped,
  parseStripList,
  stripHit,
  viteAliasFailures,
} from "./me-strip-scan.mjs";

const LIST = parseStripList(`
[strip]
src/features/billing/
src/api/entitlement.ts
src/api/budget*.ts
src-tauri/src/commands/colleague_share.rs
src-tauri/src/collab/share/
python/app/llm/proxy/quota.py
python/app/agent/share_context/
[replace]
src/flavor/teamModules.ts <= src/flavor/teamModules.me.ts
[registry]
src/flavor/teamModules.ts
[symbols]
entitlement
`);

test("清单解析：分段、目录、通配与登记点", () => {
  assert.deepEqual(LIST.errors, []);
  assert.equal(LIST.strip.length, 7);
  assert.deepEqual(LIST.replace, [
    { to: "src/flavor/teamModules.ts", from: "src/flavor/teamModules.me.ts" },
  ]);
  assert.ok(LIST.registry.has("src/flavor/teamModules.ts"));
  assert.deepEqual(LIST.symbols, ["entitlement"]);
  assert.equal(stripHit("src/features/billing/a/b.tsx", LIST.strip), "src/features/billing/");
  assert.equal(stripHit("src/features/billingx/a.ts", LIST.strip), null);
  assert.equal(stripHit("src/api/budgetRequest.ts", LIST.strip), "src/api/budget*.ts");
  assert.equal(stripHit("src/api/sub/budgetRequest.ts", LIST.strip), null);
});

test("同目录测试跟着被剥模块走", () => {
  assert.ok(isStripped("src/api/entitlement.test.ts", LIST.strip));
  assert.ok(isStripped("python/app/llm/proxy/test_quota.py", LIST.strip));
  assert.ok(!isStripped("python/app/llm/proxy/test_quota_settlement.py", LIST.strip));
  assert.ok(!isStripped("src/api/client.test.ts", LIST.strip));
});

test("清单错误：未知分段与无分段行", () => {
  const bad = parseStripList("loose\n[nope]\n[replace]\nonly-left\n");
  assert.equal(bad.errors.length, 3);
});

test("TS：相对路径、@/ 别名、动态 import、vi.mock、index 解析", () => {
  const text = [
    'import { A } from "../features/billing";',
    'import { B } from "@/api/entitlement";',
    'const c = await import("../api/budgetRequest");',
    'vi.mock("../features/billing/personal-recharge/x", () => ({}));',
    'import { ok } from "../api/client";',
  ].join("\n");
  const refs = fileStripRefs("src/stores/x.ts", text, LIST.strip);
  const byTarget = Object.fromEntries(refs.map((r) => [r.target, r.count]));
  assert.deepEqual(byTarget, {
    "src/features/billing/": 2,
    "src/api/entitlement.ts": 1,
    "src/api/budget*.ts": 1,
  });
});

test("Rust：crate:: / self:: 路径与 mod 声明（mod.rs）", () => {
  const text = [
    "use crate::commands::colleague_share::colleague_share_create;",
    "use self::share::send;",
    "// crate::commands::colleague_share 注释里不算",
    "pub mod share;",
    "use super::share::x; // mod.rs 里的 super 指上一级：crate::share，不命中",
    "use crate::commands::app::ok;",
  ].join("\n");
  const refs = fileStripRefs("src-tauri/src/collab/mod.rs", text, LIST.strip);
  const byTarget = Object.fromEntries(refs.map((r) => [r.target, r.count]));
  assert.deepEqual(byTarget, {
    "src-tauri/src/commands/colleague_share.rs": 1,
    "src-tauri/src/collab/share/": 2,
  });
});

test("Rust：同级文件里的 super:: 指父模块", () => {
  const refs = fileStripRefs(
    "src-tauri/src/collab/other.rs",
    "use super::share::send;",
    LIST.strip,
  );
  assert.deepEqual(refs, [{ target: "src-tauri/src/collab/share/", count: 1 }]);
});

test("Rust：终端客户端 tui/src 的 crate:: 按它自己的根，不串到宿主", () => {
  const list = parseStripList(`
[strip]
tui/src/login.rs
tui/src/team/
src-tauri/src/collab/share/
`);
  const text = [
    "use crate::login::LoginForm;",
    "use crate::team::office::Office;",
    "use crate::collab::share::x; // 客户端没有这个模块，不能算到宿主头上",
    "mod login;",
  ].join("\n");
  const refs = fileStripRefs("tui/src/lib.rs", text, list.strip);
  const byTarget = Object.fromEntries(refs.map((r) => [r.target, r.count]));
  assert.deepEqual(byTarget, { "tui/src/login.rs": 2, "tui/src/team/": 1 });
  const host = fileStripRefs("src-tauri/src/x.rs", "use crate::login::y;", list.strip);
  assert.deepEqual(host, []);
});

test("Python：绝对、相对、from 包 import 子模块、import_module", () => {
  const text = [
    "from app.llm.proxy.quota import settle",
    "from .quota import x",
    "from app.agent import share_context",
    'mod = importlib.import_module("app.agent.share_context.constants")',
    "from app.llm.proxy import stream_events",
  ].join("\n");
  const refs = fileStripRefs("python/app/llm/proxy/stream_events.py", text, LIST.strip);
  const byTarget = Object.fromEntries(refs.map((r) => [r.target, r.count]));
  assert.deepEqual(byTarget, {
    "python/app/llm/proxy/quota.py": 2,
    "python/app/agent/share_context/": 2,
  });
});

test("vite 别名名单必须覆盖 src/flavor 的 replace 项", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-strip-"));
  fs.writeFileSync(path.join(root, "vite.config.ts"), 'const ME_TEAM_TABLES = ["teamQuota"];\n');
  const list = parseStripList(
    "[replace]\nsrc/flavor/teamQuota.ts <= src/flavor/teamQuota.me.ts\nsrc/flavor/teamBilling.ts <= src/flavor/teamBilling.me.ts\n",
  );
  const failures = viteAliasFailures(root, list);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /teamBilling/);
});

test("导出树识别：[replace] 来源都不在、目标都在才算，缺一半仍按内部仓库查", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-strip-"));
  const put = (rel) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), "");
  };
  put("export/me-strip.list");
  fs.writeFileSync(
    path.join(root, "export/me-strip.list"),
    "[replace]\na.ts <= a.me.ts\nb.py <= b_me.py\n",
  );
  ["a.ts", "a.me.ts", "b.py", "b_me.py"].forEach(put);
  const repo = isExportedTree(root);
  fs.rmSync(path.join(root, "a.me.ts"));
  const half = isExportedTree(root);
  fs.rmSync(path.join(root, "b_me.py"));
  const exported = isExportedTree(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.deepEqual([repo, half, exported], [false, false, true]);
});

test("基线比较：变多与新增失败，变少只提示", () => {
  const { increased, decreased } = compareBaseline({ a: 3, b: 1, c: 1 }, { a: 2, b: 2 });
  assert.deepEqual(increased, [
    { file: "a", count: 3, allowed: 2 },
    { file: "c", count: 1, allowed: 0 },
  ]);
  assert.deepEqual(decreased, [{ file: "b", count: 1, allowed: 2 }]);
});
