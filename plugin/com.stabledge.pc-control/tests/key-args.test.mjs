/* pc.key 的 name / key 参数归一（Worker 层，假宿主，不发真实输入）。宿主层见 tests/key-name.ps1。
 * 运行：node --test plugin/com.stabledge.pc-control/tests/key-args.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createControl } from "../payload/worker/control.mjs";
import { createOps } from "../payload/worker/pc-ops.mjs";
import { describe } from "../payload/worker/target-label.mjs";
import {
  KEY_NAME_FIELD, KEY_ALIAS_FIELD, REDACTED_VALUE, MSG_KEY_REDACTED, keyName, normalizeKeyArgs,
} from "../payload/worker/key-args.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = fs.readFileSync(path.join(HERE, "..", "payload", "agent", "SKILL.md"), "utf8");
const CTX = { thread_id: "t1", stream_id: "s1" };
const makeError = (code, msg) => Object.assign(new Error(`${code}: ${msg}`), { code });

/* 假宿主照 host.ps1 的 key 分支返回 {pressed, times}；记录收到的参数 */
function harness() {
  const calls = [];
  const hostCall = async (op, args) => {
    calls.push({ op, args });
    if (op !== "key") return { ok: true };
    const n = args.name ?? args.key;
    if (!["esc", "enter", "tab", "a"].includes(String(n).toLowerCase())) throw makeError("UNKNOWN_KEY", n);
    return { pressed: String(n).toLowerCase(), times: args.times ?? 1 };
  };
  const haltFile = { set() {}, clear() {} };
  const control = createControl({ overlay: null, haltFile, makeError });
  const ops = createOps({ ops: { "pc.key": "key", "pc.batch": null }, ungated: new Set(), control, hostCall, makeError });
  control.begin(CTX, "pc.key", {});
  return { calls, ops };
}

test("常量：字段名与脱敏占位值、BAD_ARGS 文案", () => {
  assert.equal(KEY_NAME_FIELD, "name"); assert.equal(KEY_ALIAS_FIELD, "key"); assert.equal(REDACTED_VALUE, "[REDACTED]");
  assert.equal(MSG_KEY_REDACTED, "键名被应用的脱敏替换了：请改用 pc.key {name: ...} 或 pc.hotkey {keys: [...]}");
});

test("归一：name 优先，key 是等价别名；发给宿主的参数里没有 key 字段", () => {
  assert.deepEqual(normalizeKeyArgs({ name: "esc", times: 2 }, makeError), { name: "esc", times: 2 });
  assert.deepEqual(normalizeKeyArgs({ key: "esc", times: 2 }, makeError), { name: "esc", times: 2 });
  assert.deepEqual(normalizeKeyArgs({ name: "tab", key: "esc" }, makeError), { name: "tab" });
  assert.deepEqual(normalizeKeyArgs({}, makeError), {});
  assert.equal(keyName({ key: "a" }), "a"); assert.equal(keyName({ name: "b", key: "a" }), "b");
});

test("pc.key：name 传 esc / enter / tab 都正常执行，结果是 {pressed, times}，没有 key 字段", async () => {
  for (const k of ["esc", "enter", "tab"]) {
    const h = harness();
    const r = await h.ops.runOne("pc.key", { name: k });
    assert.deepEqual(r, { pressed: k, times: 1 });
    assert.equal("key" in r, false);
    assert.equal("key" in h.calls[0].args, false);
  }
});

test("pc.key：key 别名也能执行；key 与 name 传同一个键名，结果完全相同", async () => {
  const a = harness(); const b = harness();
  const byName = await a.ops.runOne("pc.key", { name: "enter", times: 3 });
  const byKey = await b.ops.runOne("pc.key", { key: "enter", times: 3 });
  assert.deepEqual(byKey, byName);
  assert.deepEqual(a.calls, b.calls, "发给宿主的参数也完全相同");
});

test("pc.key：键名是 [REDACTED]（name 或 key）→ BAD_ARGS + 文案，不发给宿主", async () => {
  for (const input of [{ name: REDACTED_VALUE }, { key: REDACTED_VALUE }, { key: REDACTED_VALUE, name: REDACTED_VALUE }]) {
    const h = harness();
    await assert.rejects(h.ops.runOne("pc.key", input), (e) => e.code === "BAD_ARGS" && e.message === `BAD_ARGS: ${MSG_KEY_REDACTED}`);
    assert.equal(h.calls.length, 0);
  }
  // name 是真实键名、key 被脱敏：以 name 为准，照常执行
  const h = harness();
  assert.deepEqual(await h.ops.runOne("pc.key", { name: "esc", key: REDACTED_VALUE }), { pressed: "esc", times: 1 });
});

test("pc.key：未知键名的错误照常显示键名（UNKNOWN_KEY: foo）", async () => {
  for (const input of [{ name: "foo" }, { key: "foo" }]) {
    const h = harness();
    await assert.rejects(h.ops.runOne("pc.key", input), (e) => e.code === "UNKNOWN_KEY" && e.message === "UNKNOWN_KEY: foo");
  }
});

test("batch 里的 key 步骤同样适用：name / key 别名 / [REDACTED] → 该步 BAD_ARGS", async () => {
  const h = harness();
  const r = await h.ops.runOne("pc.batch", { continue_on_error: true, steps: [
    { op: "key", args: { name: "tab" } }, { op: "pc.key", args: { key: "enter" } }, { op: "key", args: { key: REDACTED_VALUE } },
  ] });
  assert.deepEqual(r.results.map((s) => s.ok), [true, true, false]);
  assert.deepEqual(r.results[0].result, { pressed: "tab", times: 1 });
  assert.deepEqual(r.results[1].result, { pressed: "enter", times: 1 });
  assert.equal(r.results[2].code, "BAD_ARGS"); assert.equal(r.results[2].error, `BAD_ARGS: ${MSG_KEY_REDACTED}`);
  assert.ok(h.calls.every((c) => !("key" in c.args)));
});

test("describe：控制条文案对 name 与 key 一致", () => {
  assert.deepEqual(describe("key", { name: "esc" }), describe("key", { key: "esc" }));
  assert.equal(describe("key", { name: "esc", key: "tab" }).target, "esc");
});

test("SKILL：pc.key 参数表用 name，写明 key 与 name 等价、优先用 name", () => {
  assert.match(SKILL, /\| `pc\.key` \| `\{name, times\?\}`/);
  assert.ok(SKILL.includes("`key` 与 `name` 等价"));
  assert.ok(SKILL.includes("目前应用可能把 `key` 的值脱敏，所以优先用 `name`"));
});
