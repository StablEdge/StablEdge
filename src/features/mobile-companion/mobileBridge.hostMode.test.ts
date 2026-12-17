/**
 * 宿主投影（齐5）下的手机桥：窗口不再自己推帧，sync / 打开 / 关闭 / 跟踪 / 手机处理掉的待处理项
 * 一律记成 `BridgeAction` 随投影输入交给宿主；回退开关 `ts` 时照旧本地推。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeAction, BridgeInput, JsonValue } from "../../generated/commands";

type Sent = { seq: number; input: BridgeInput; actions: BridgeAction[] };
type ThreadStub = { id: string; title: string; createdAt: number; updatedAt: number };

const mocks = vi.hoisted(() => ({
  pushed: [] as Array<{ deviceId: string | null; kind: string }>,
  sent: [] as Array<{ seq: number; input: unknown; actions: unknown[] }>,
  hydrated: vi.fn(async () => undefined),
  chat: { threads: [] as ThreadStub[] },
  /** 宿主对接下来几份输入的回答（用完按收下）。 */
  accept: [] as boolean[],
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => ({
      threads: mocks.chat.threads,
      segmentsByThread: {},
      renderPagesByThread: {},
      streamingByThread: {},
      modeTransitioningByThread: {},
      statusTextByThread: {},
      errorNoticeByThread: {},
      fileOutputsByThread: {},
      modeByThread: {},
      ensureThreadHydrated: mocks.hydrated,
    }),
    subscribe: () => () => undefined,
  },
}));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: {
    getState: () => ({ models: [], selectedModelKey: "", modelByThread: {}, effortByModel: {} }),
    subscribe: () => () => undefined,
  },
  resolveThreadModelKey: () => "",
  resolveThreadThinking: () => true,
  resolveModelEffort: () => null,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ state: { workspaces: [] } }) },
}));
vi.mock("../plugin-workspace/agentBindings", () => ({ bindingsForThread: () => [] }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(async () => null) }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../api/mobile", () => ({
  pushToMobile: async (deviceId: string | null, kind: string) => {
    mocks.pushed.push({ deviceId, kind });
    return 1;
  },
  sendBridgeInput: async (seq: number, input: unknown, actions: unknown[]) => {
    mocks.sent.push({ seq, input, actions });
    return mocks.accept.shift() ?? true;
  },
  ackMobile: async () => true,
  getMobileStatus: async () => ({ devices: [] }),
}));
// 投影输入本身由 mobileParity.test.ts 对着夹具逐字段比；这里只看动作与谁来推。
vi.mock("./bridgeInput", () => ({
  buildBridgeInput: () => ({ marker: "input" }),
  // 宿主收下过的对话下一份列为没变；每份都记下当前对话。
  buildHostInput: (before: ReadonlyMap<string, unknown>) => ({
    input: { marker: "input", segments_unchanged: [...before.keys()] },
    sent: new Map(mocks.chat.threads.map((thread): [string, object] => [thread.id, {}])),
  }),
}));

import { handleInbound, resetMobileBridgeForTest } from "./mobileBridge";
import { declinedByPhone } from "./bridgeNeeds";
import { HOST_INPUT_MS, installHostSide, sendHostInput } from "./bridgeHost";
import { invokeCmd } from "../../platform/invoke";
import { PROJECTION_SOURCE, setProjectionSourceForTest } from "./projectionSource";

const DEVICE = "dev1";
const THREAD = "t1";

const inbound = (type: string, body: Record<string, unknown> = {}) =>
  handleInbound({ device_id: DEVICE, frame_id: `f-${type}`, type, body: body as JsonValue });

const sent = (): Sent[] => mocks.sent as Sent[];
const allActions = (): BridgeAction[] => sent().flatMap((input) => input.actions);

beforeEach(() => {
  mocks.pushed.length = 0;
  mocks.sent.length = 0;
  mocks.hydrated.mockClear();
  mocks.accept.length = 0;
  mocks.chat.threads = [{ id: THREAD, title: THREAD, createdAt: 0, updatedAt: 1 }];
  setProjectionSourceForTest(PROJECTION_SOURCE.HOST);
  resetMobileBridgeForTest();
});

afterEach(() => {
  vi.useRealTimers();
  setProjectionSourceForTest(null);
});

describe("host projection", () => {
  it("hands sync to the host as a snapshot action and pushes nothing itself", async () => {
    expect(await inbound("sync")).toEqual({ ok: true });
    expect(allActions()).toEqual([{ type: "snapshot", device_id: DEVICE }]);
    expect(sent()[0].input).toEqual({ marker: "input", segments_unchanged: [] });
    expect(mocks.pushed).toEqual([]);
  });

  it("hydrates the opened conversation and waits for the host to handle the open", async () => {
    expect(await inbound("conversation.open", { conversation_id: THREAD })).toEqual({ ok: true });
    expect(mocks.hydrated).toHaveBeenCalledWith(THREAD);
    expect(allActions()).toEqual([{ type: "open", device_id: DEVICE, conversation_id: THREAD }]);
    expect(mocks.pushed).toEqual([]);
  });

  it("still refuses to open an unknown conversation without bothering the host", async () => {
    const ack = await inbound("conversation.open", { conversation_id: "missing" });
    expect(ack.ok).toBe(false);
    expect(sent()).toEqual([]);
  });

  it("batches a close into the next input after the merge interval", async () => {
    vi.useFakeTimers();
    expect(await inbound("conversation.close", { conversation_id: THREAD })).toEqual({ ok: true });
    expect(sent()).toEqual([]);
    await vi.advanceTimersByTimeAsync(HOST_INPUT_MS);
    expect(allActions()).toEqual([{ type: "close", device_id: DEVICE, conversation_id: THREAD }]);
    expect(mocks.pushed).toEqual([]);
  });

  it("reports a phone decline and retracts it when rolled back before sending", async () => {
    declinedByPhone.add("q:1");
    declinedByPhone.add("q:2");
    expect(declinedByPhone.delete("q:2")).toBe(true);
    expect(declinedByPhone.has("q:1")).toBe(false);
    await sendHostInput();
    expect(allActions()).toEqual([{ type: "declined_by_phone", need_id: "q:1" }]);
  });

  it("numbers inputs in increasing order and sends each action once", async () => {
    await inbound("sync");
    await sendHostInput();
    const [first, second] = sent();
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(first.actions).toHaveLength(1);
    expect(second.actions).toEqual([]);
  });

  it("folds a send requested while another is still waiting into that one", async () => {
    const first = sendHostInput();
    const second = sendHostInput();
    expect(second).toBe(first);
    await Promise.all([first, second]);
    expect(sent()).toHaveLength(1);
  });

  it("only leaves out unchanged conversations the host has acknowledged", async () => {
    await sendHostInput();
    await sendHostInput();
    const [first, second] = sent();
    expect(first.input.segments_unchanged).toEqual([]);
    expect(second.input.segments_unchanged).toEqual([THREAD]);
  });

  it("sends everything again after the host refuses an input", async () => {
    await sendHostInput();
    mocks.accept.push(false);
    await sendHostInput();
    await sendHostInput();
    const [, refused, retried] = sent();
    expect(refused.input.segments_unchanged).toEqual([THREAD]);
    expect(retried.input.segments_unchanged).toEqual([]);
  });
});

describe("window projection fallback (ts)", () => {
  it("pushes the snapshot itself and never calls the host", async () => {
    setProjectionSourceForTest(PROJECTION_SOURCE.TS);
    resetMobileBridgeForTest([DEVICE]);
    expect(await inbound("sync")).toEqual({ ok: true });
    expect(mocks.pushed.map((frame) => frame.kind)).toContain("snapshot");
    expect(sent()).toEqual([]);
  });

  it("tells the host to let go exactly once when the bridge is installed", async () => {
    setProjectionSourceForTest(null);
    vi.mocked(invokeCmd).mockResolvedValueOnce(PROJECTION_SOURCE.TS);
    const refreshOnline = vi.fn(async () => undefined);
    const side = await installHostSide(refreshOnline);
    expect(allActions()).toEqual([{ type: "release" }]);
    // 在线刷新照用窗口自己的 refreshOnline，只是一次跑完再跑下一次（设备变化连着来时不乱序）。
    let finish: (value: undefined) => void = () => undefined;
    refreshOnline.mockImplementationOnce(() => new Promise<undefined>((r) => (finish = r)));
    const first = side.online();
    const second = side.online();
    await Promise.resolve();
    expect(refreshOnline).toHaveBeenCalledTimes(1);
    finish(undefined);
    await Promise.all([first, second]);
    expect(refreshOnline).toHaveBeenCalledTimes(2);
    expect(side.own).toEqual([]);
    // 之后的 store 变化与手机帧都不再打扰宿主。
    await sendHostInput();
    await inbound("sync");
    expect(sent()).toHaveLength(1);
  });

  it("keeps declines in the local set", () => {
    setProjectionSourceForTest(PROJECTION_SOURCE.TS);
    declinedByPhone.add("q:1");
    expect(declinedByPhone.has("q:1")).toBe(true);
    declinedByPhone.clear();
  });
});
