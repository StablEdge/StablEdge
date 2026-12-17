import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import {
  PLUGIN_CHIP_DRAG_CANCEL_KEY,
  PLUGIN_CHIP_DRAG_PHASE,
} from "../chat/plugin-chip-drag/constants";
import {
  MAX_PLUGIN_BRIDGE_REQUESTS_PER_WINDOW,
  PLUGIN_BRIDGE_RATE_WINDOW_MS,
} from "./bridgeConstants";

/**
 * 注入 SDK 的 `chat.startChipDrag`（`sdk_chip_drag_script.rs`）：原样 JS 在这里执行，验证 start 带手势、
 * move 节流（留出宿主限流余量）、松手 / Esc 收尾、新拖拽顶替旧拖拽，以及 start 失败时不再转发。
 */
const CHAT_SCRIPT_SOURCE = "src-tauri/src/plugin/workspace/sdk_chip_drag_script.rs";
const RAW_SCRIPT = /const CHIP_DRAG_SCRIPT: &str = r#"([\s\S]*?)"#;/;
const SDK_SCRIPT_SOURCE = "src-tauri/src/plugin/workspace/sdk_script.rs";
const CHAT_API_SOURCE = "src-tauri/src/plugin/workspace/sdk_chat_script.rs";
const rust = readFileSync(resolve(CHAT_SCRIPT_SOURCE), "utf8");

function rustNumber(name: string): number {
  const match = new RegExp(`\\bconst ${name}: u64 = ([0-9_]+);`).exec(rust);
  if (!match) throw new Error(`${CHAT_SCRIPT_SOURCE} 中找不到 ${name}`);
  return Number(match[1].replaceAll("_", ""));
}

function rustString(name: string): string {
  const match = new RegExp(`\\bconst ${name}: &str = "([^"]*)";`).exec(rust);
  if (!match) throw new Error(`${CHAT_SCRIPT_SOURCE} 中找不到 ${name}`);
  return match[1];
}

const MOVE_INTERVAL_MS = rustNumber("CHIP_DRAG_MOVE_MIN_INTERVAL_MS");
const INVALID_REQUEST = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST;

type Params = Record<string, unknown>;
type Sent = { method: string; params: Params };
type ChipDragResult = { inserted: boolean };
type StartChipDrag = (event: unknown, options: unknown) => Promise<ChipDragResult>;
interface Deferred {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

interface Harness {
  win: EventTarget;
  sent: Sent[];
  starts: Deferred[];
  startChipDrag: StartChipDrag;
  chatApi: { startChipDrag: StartChipDrag };
}

let uuid = 0;

function loadChatScript(activated = true): Harness {
  const template = RAW_SCRIPT.exec(rust)?.[1];
  if (!template) throw new Error(`${CHAT_SCRIPT_SOURCE} 中找不到拖拽片段`);
  const sent: Sent[] = [];
  const starts: Deferred[] = [];
  const request = (method: string, params: Params) => {
    sent.push({ method, params });
    if (params.phase !== PLUGIN_CHIP_DRAG_PHASE.START) return Promise.resolve({});
    return new Promise((resolvePromise, rejectPromise) => {
      starts.push({ resolve: resolvePromise, reject: rejectPromise });
    });
  };
  // 与 Rust `render()` 注入的 const 前缀同名同值。
  const prefix = [
    `const CHIP_DRAG_METHOD = ${JSON.stringify(PLUGIN_WORKSPACE_METHOD.CHAT_CHIP_DRAG)};`,
    `const CHIP_DRAG_PHASE_START = ${JSON.stringify(rustString("PHASE_START"))};`,
    `const CHIP_DRAG_PHASE_MOVE = ${JSON.stringify(rustString("PHASE_MOVE"))};`,
    `const CHIP_DRAG_PHASE_END = ${JSON.stringify(rustString("PHASE_END"))};`,
    `const CHIP_DRAG_PHASE_CANCEL = ${JSON.stringify(rustString("PHASE_CANCEL"))};`,
    `const CHIP_DRAG_MOVE_MIN_INTERVAL_MS = ${MOVE_INTERVAL_MS};`,
    `const CHIP_DRAG_CANCEL_KEY = ${JSON.stringify(rustString("CANCEL_KEY"))};`,
  ].join("\n");
  const win = new EventTarget();
  const factory = new Function(
    "window",
    "request",
    "userActivated",
    "crypto",
    // 与 Rust `render()` 同形：常量和主体包在立即执行函数里，只交出 startChipDrag；
    // chat 对象由 sdk_chat_script.rs 组装。
    [
      `const INVALID_REQUEST_CODE = ${JSON.stringify(INVALID_REQUEST)};`,
      `const startChipDrag = (() => {\n${prefix}\n${template}\nreturn startChipDrag;\n})();`,
      "return { startChipDrag, chatApi: Object.freeze({ startChipDrag }) };",
    ].join("\n"),
  ) as (...args: unknown[]) => Pick<Harness, "startChipDrag" | "chatApi">;
  const api = factory(win, request, () => activated, {
    randomUUID: () => `uuid-${(uuid += 1)}`,
  });
  return { win, sent, starts, ...api };
}

function pointerDown(pointerId = 1) {
  return {
    pointerId,
    clientX: 10,
    clientY: 12,
    target: { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() },
  };
}

function fire(win: EventTarget, type: string, fields: Record<string, unknown>) {
  win.dispatchEvent(Object.assign(new Event(type), fields));
}

function phases(harness: Harness): unknown[] {
  return harness.sent.map((entry) => entry.params.phase);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SDK chat.startChipDrag", () => {
  it("并入 chatApi 挂在 stabledgePlugin.chat 下，且拖拽片段不建 chat 对象", () => {
    const sdk = readFileSync(resolve(SDK_SCRIPT_SOURCE), "utf8");
    const chat = readFileSync(resolve(CHAT_API_SOURCE), "utf8");
    expect(sdk).toContain("chat: chatApi,");
    expect(sdk).not.toContain("Object.freeze({ startChipDrag })");
    expect(sdk).not.toContain("chip_drag_script");
    expect(chat).toContain("super::sdk_chip_drag_script::render()");
    expect(chat).toContain("  startChipDrag\n}});");
    expect(RAW_SCRIPT.exec(rust)?.[1]).not.toContain("chatApi");
  });

  it("与宿主常量一致，节流间隔给宿主限流留了余量", () => {
    expect(rustString("PHASE_START")).toBe(PLUGIN_CHIP_DRAG_PHASE.START);
    expect(rustString("PHASE_MOVE")).toBe(PLUGIN_CHIP_DRAG_PHASE.MOVE);
    expect(rustString("PHASE_END")).toBe(PLUGIN_CHIP_DRAG_PHASE.END);
    expect(rustString("PHASE_CANCEL")).toBe(PLUGIN_CHIP_DRAG_PHASE.CANCEL);
    expect(rustString("CANCEL_KEY")).toBe(PLUGIN_CHIP_DRAG_CANCEL_KEY);
    const movesPerWindow = PLUGIN_BRIDGE_RATE_WINDOW_MS / MOVE_INTERVAL_MS;
    expect(movesPerWindow).toBeLessThan(MAX_PLUGIN_BRIDGE_REQUESTS_PER_WINDOW / 2);
  });

  it("start 带手势与包裹字段，捕获指针；未给的字段不发", async () => {
    const harness = loadChatScript();
    const down = pointerDown();
    void harness.chatApi.startChipDrag(down, { chip: "card", label: "第 3 页" });
    expect(down.target.setPointerCapture).toHaveBeenCalledWith(1);
    expect(harness.sent[0]).toEqual({
      method: PLUGIN_WORKSPACE_METHOD.CHAT_CHIP_DRAG,
      params: {
        phase: "start",
        drag_id: "uuid-" + uuid,
        chip: "card",
        label: "第 3 页",
        x: 10,
        y: 12,
        user_activated: true,
      },
    });
  });

  it("move 节流：一个间隔内只发最后一个点", async () => {
    const harness = loadChatScript();
    void harness.startChipDrag(pointerDown(), { chip: "card" });
    for (const x of [20, 21, 22])
      fire(harness.win, "pointermove", { pointerId: 1, clientX: x, clientY: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.sent.filter((entry) => entry.params.phase === "move")).toHaveLength(1);
    expect(harness.sent.at(-1)?.params).toMatchObject({ phase: "move", x: 22 });

    fire(harness.win, "pointermove", { pointerId: 1, clientX: 30, clientY: 0 });
    fire(harness.win, "pointermove", { pointerId: 2, clientX: 99, clientY: 0 });
    await vi.advanceTimersByTimeAsync(MOVE_INTERVAL_MS - 1);
    expect(harness.sent.filter((entry) => entry.params.phase === "move")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.sent.at(-1)?.params).toMatchObject({ phase: "move", x: 30 });
  });

  it("松手发 end 并收尾；以 start 的回包结束 Promise", async () => {
    const harness = loadChatScript();
    const down = pointerDown();
    const result = harness.startChipDrag(down, { chip: "card" });
    fire(harness.win, "pointerup", { pointerId: 1, clientX: 40, clientY: 50 });
    expect(harness.sent.at(-1)?.params).toMatchObject({ phase: "end", x: 40, y: 50 });
    expect(down.target.releasePointerCapture).toHaveBeenCalledWith(1);
    fire(harness.win, "pointermove", { pointerId: 1, clientX: 41, clientY: 50 });
    await vi.advanceTimersByTimeAsync(MOVE_INTERVAL_MS);
    expect(phases(harness)).toEqual(["start", "end"]);
    harness.starts[0].resolve({ inserted: true });
    await expect(result).resolves.toEqual({ inserted: true });
  });

  it("Esc 发 cancel", async () => {
    const harness = loadChatScript();
    const result = harness.startChipDrag(pointerDown(), { chip: "card" });
    fire(harness.win, "keydown", { key: PLUGIN_CHIP_DRAG_CANCEL_KEY });
    expect(phases(harness)).toEqual(["start", "cancel"]);
    harness.starts[0].resolve({ inserted: false });
    await expect(result).resolves.toEqual({ inserted: false });
  });

  it("宿主自己结束了拖拽（主窗口松手）：start 回包后不再转发", async () => {
    const harness = loadChatScript();
    const result = harness.startChipDrag(pointerDown(), { chip: "card" });
    harness.starts[0].resolve({ inserted: true });
    await expect(result).resolves.toEqual({ inserted: true });
    fire(harness.win, "pointerup", { pointerId: 1, clientX: 1, clientY: 1 });
    expect(phases(harness)).toEqual(["start"]);
  });

  it("start 被拒（没手势 / 未声明）：Promise 拒绝，之后不再转发", async () => {
    const harness = loadChatScript(false);
    const result = harness.startChipDrag(pointerDown(), { chip: "card" });
    expect(harness.sent[0].params.user_activated).toBe(false);
    const failure = Object.assign(new Error("gesture"), {
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
    });
    harness.starts[0].reject(failure);
    await expect(result).rejects.toBe(failure);
    fire(harness.win, "pointerup", { pointerId: 1, clientX: 1, clientY: 1 });
    expect(phases(harness)).toEqual(["start"]);
  });

  it("新拖拽顶替旧拖拽：先给旧的发 cancel", () => {
    const harness = loadChatScript();
    void harness.startChipDrag(pointerDown(1), { chip: "card" });
    const firstId = harness.sent[0].params.drag_id;
    void harness.startChipDrag(pointerDown(2), { chip: "card" });
    expect(harness.sent.map((entry) => [entry.params.phase, entry.params.drag_id])).toEqual([
      ["start", firstId],
      ["cancel", firstId],
      ["start", harness.sent[2].params.drag_id],
    ]);
    expect(harness.sent[2].params.drag_id).not.toBe(firstId);
  });

  it("参数不对：就地以 INVALID_REQUEST 拒绝，不发请求", async () => {
    const harness = loadChatScript();
    await expect(harness.startChipDrag({}, { chip: "card" })).rejects.toMatchObject({
      code: INVALID_REQUEST,
    });
    await expect(harness.startChipDrag(pointerDown(), { chip: "" })).rejects.toMatchObject({
      code: INVALID_REQUEST,
    });
    expect(harness.sent).toEqual([]);
  });
});
