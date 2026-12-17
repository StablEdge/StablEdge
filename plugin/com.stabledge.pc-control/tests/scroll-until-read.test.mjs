// pc.scroll_until：只读查询（取容器位置）也带 timeout_ms 且不超过剩余时间（宿主 Walk/Read 逐次限时的 Worker 侧）。
// 运行：node --test plugin/com.stabledge.pc-control/tests/scroll-until-read.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { scrollUntil, BOX_TREE_MAX_TIMEOUT_MS } from "../payload/worker/scroll-until.mjs";
import { fakeHost, CLOCK_START } from "./fake-host.mjs";

const TIMEOUT = 6000;

function timed(h) {
  const base = h.deps.hostCall;
  h.deps.hostCall = async (op, args) => { const r = await base(op, args); h.calls.at(-1).t = h.clock.t; return r; };
  return h;
}

test("滚轮兜底取 ref 容器位置：get_value 带 timeout_ms，且不超过剩余时间与上限", async () => {
  const h = timed(fakeHost({ pattern: false, visibleAfter: 1 }));
  await scrollUntil({ ref: "e2", name: "目标", timeout_ms: TIMEOUT }, h.deps);
  const read = h.calls.find((c) => c.op === "ui_action");
  assert.equal(read.args.action, "get_value");
  assert.ok(Number.isInteger(read.args.timeout_ms));
  assert.ok(read.args.timeout_ms <= Math.min(BOX_TREE_MAX_TIMEOUT_MS, TIMEOUT - (read.t - CLOCK_START)));
});

test("滚轮兜底取窗口位置：ui_tree 带 timeout_ms，且不超过剩余时间", async () => {
  const h = timed(fakeHost({ pattern: false, visibleAfter: 1 }));
  await scrollUntil({ title: "x", name: "目标", timeout_ms: TIMEOUT }, h.deps);
  const tree = h.calls.find((c) => c.op === "ui_tree");
  assert.ok(tree.args.timeout_ms <= Math.min(BOX_TREE_MAX_TIMEOUT_MS, TIMEOUT - (tree.t - CLOCK_START)));
});

test("宿主查找因超时只返回部分结果（truncated + timeout、无命中）：按未找到处理，继续滚", async () => {
  const h = fakeHost({ visibleAfter: 2 });
  const base = h.deps.hostCall;
  let finds = 0;
  h.deps.hostCall = async (op, args) => {
    if (op === "ui_find" && finds++ === 0) return { matches: [], count: 0, truncated: true, timeout: true };
    return base(op, args);
  };
  const r = await scrollUntil({ title: "x", name: "目标" }, h.deps);
  assert.equal(r.found, true);
  assert.equal(r.steps, 2);
});
