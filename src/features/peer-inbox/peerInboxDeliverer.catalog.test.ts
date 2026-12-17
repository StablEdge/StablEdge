/**
 * 启动期模型目录未就绪（凭据租约还没装好 → 401 → unavailable）时的来信投递：系统轮软拒绝、
 * 不弹错误通知、不计失败、不 parked；目录一变为 ready 就补投（含已 parked 的对话）。
 * 发送走真实的模型闸门（`gateSendModel`），只把「Host 登记本轮流」替换成直接回调。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendMessageOptions } from "../../entities/chat/types";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: () => Promise.resolve(() => undefined),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { useModelStore } = await import("../../stores/modelStore");
const { CMD } = await import("../../platform/commands");
const { currentAccountScopeGeneration } = await import("../../platform/accountScope");
const { SEND_REJECT_REASON } = await import("../../entities/chat/segmentTypes");
const { MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS, gateSendModel, resetModelGateForTests } =
  await import("../../stores/chatActions/sendModelGate");
const { resetThreadIdleSignalForTests } = await import("../../stores/chatActions/threadIdleSignal");
const { PEER_ERROR_RETRY_MS, PEER_MAX_CONSECUTIVE_ERRORS, PEER_STREAM_ACTIVE_RETRY_MS } =
  await import("./constants");
const { DELIVERY_OUTCOME, outcomeOf } = await import("./deliveryLoop");
const { onModelCatalogReady } = await import("./catalogWatch");
const { ensurePeerDelivery, installPeerInboxDeliverer, resetPeerInboxForTests } =
  await import("./peerInboxDeliverer");

const THREAD = "thread-b";
const MODEL_KEY = "claude";
const MODEL = { key: MODEL_KEY, label: "Claude", displayName: "Claude" };
/** 远超「连续失败即 parked」所需的时长（3 次 × 3s）。 */
const LONG_UNAVAILABLE_MS = PEER_MAX_CONSECUTIVE_ERRORS * PEER_ERROR_RETRY_MS * 4;
const TICK_MS = 50;

const CLAIM = {
  claim_id: "pc1",
  thread_id: THREAD,
  content: "<peer-message>…</peer-message>",
  messages: [
    {
      id: "pm_1",
      chain_id: "chain-1",
      from_thread_id: "thread-a",
      from_title: "A",
      from_workspace_uuid: null,
      to_thread_id: THREAD,
      in_reply_to: null,
      hop: 1,
      body: "你好",
      created_at_ms: 1,
    },
  ],
};

type Delivered = { delivered: boolean };
const settleCalls = () =>
  invokeCmd.mock.calls
    .filter(([name]) => name === CMD.PEER_INBOX_SETTLE)
    .map(([, args]) => args as Delivered);
const deliveredCount = () => settleCalls().filter((args) => args.delivered).length;
const pendingCalls = () =>
  invokeCmd.mock.calls.filter(([name]) => name === CMD.PEER_INBOX_PENDING).length;

let catalogReady = false;
const loadModels = vi.fn(async () => {
  useModelStore.setState(
    catalogReady ? { models: [MODEL], catalogStatus: "ready" } : { catalogStatus: "unavailable" },
  );
});

/** 走真实模型闸门；放行即视为 Host 已登记本轮流。 */
const sendMessage = vi.fn((options: SendMessageOptions) => {
  const blocked = gateSendModel({
    options,
    requestedModelKey: options.modelKey ?? "",
    generation: currentAccountScopeGeneration(),
    set: useChatStore.setState as never,
    get: useChatStore.getState as never,
  });
  if (!blocked) options.onUserSegmentSaved?.(`seg-${sendMessage.mock.calls.length}`);
});

function inboxUntilDelivered(): void {
  invokeCmd.mockImplementation(async (cmd: string, args?: Delivered) => {
    if (cmd === CMD.AGENT_ACTIVE_STREAMS) return [];
    if (cmd === CMD.PEER_INBOX_CLAIM) return deliveredCount() > 0 ? null : CLAIM;
    if (cmd === CMD.PEER_INBOX_SETTLE) return args?.delivered ? 1 : 0;
    if (cmd === CMD.PEER_INBOX_PENDING) return [THREAD];
    return null;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  invokeCmd.mockReset();
  sendMessage.mockClear();
  loadModels.mockClear();
  catalogReady = false;
  resetPeerInboxForTests();
  resetModelGateForTests();
  resetThreadIdleSignalForTests();
  useModelStore.setState({
    models: [],
    selectedModelKey: MODEL_KEY,
    modelByThread: {},
    catalogStatus: "unavailable",
    loading: false,
    loadModels,
  });
  useChatStore.setState({
    threads: [{ id: THREAD, title: THREAD, createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
    streamingByThread: {},
    modeTransitioningByThread: {},
    modeByThread: { [THREAD]: "agent" },
    errorNoticeByThread: {},
    sendMessage,
  });
  inboxUntilDelivered();
});

afterEach(() => vi.useRealTimers());

describe("peer inbox delivery while the model catalog is unavailable", () => {
  it("目录未就绪的拒发按忙处理", () => {
    const pending = { kind: "rejected", reason: SEND_REJECT_REASON.MODEL_CATALOG_PENDING } as const;
    expect(outcomeOf(pending)).toBe(DELIVERY_OUTCOME.BUSY);
    expect(outcomeOf({ kind: "rejected" })).toBe(DELIVERY_OUTCOME.REJECTED);
  });

  it("系统轮遇到 unavailable：不弹通知、不计失败、不 parked，刷新按间隔节流", async () => {
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(LONG_UNAVAILABLE_MS);
    expect(useChatStore.getState().errorNoticeByThread[THREAD]).toBeUndefined();
    expect(deliveredCount()).toBe(0);
    // 仍在按忙退避重投：远多于「连续失败即 parked」的次数。
    expect(settleCalls().length).toBeGreaterThan(PEER_MAX_CONSECUTIVE_ERRORS + 1);
    const maxRefreshes = Math.ceil(LONG_UNAVAILABLE_MS / MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS);
    expect(loadModels.mock.calls.length).toBeLessThanOrEqual(maxRefreshes + 1);
    expect(loadModels.mock.calls.length).toBeLessThan(sendMessage.mock.calls.length);
  });

  it("目录变为 ready 后自动送达，且只送一次", async () => {
    ensurePeerDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(LONG_UNAVAILABLE_MS);
    catalogReady = true;
    await vi.advanceTimersByTimeAsync(
      MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS + PEER_STREAM_ACTIVE_RETRY_MS,
    );
    expect(deliveredCount()).toBe(1);
    expect(useChatStore.getState().errorNoticeByThread[THREAD]).toBeUndefined();
    const sends = sendMessage.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LONG_UNAVAILABLE_MS);
    expect(sendMessage.mock.calls.length).toBe(sends);
  });

  it("已 parked 的对话在目录 ready 边沿被补投，ready → ready 不重复触发", async () => {
    // 先让对话因真失败（无原因拒发）停下。
    sendMessage.mockImplementation((options: SendMessageOptions) => options.onRejected?.());
    const dispose = installPeerInboxDeliverer();
    await vi.advanceTimersByTimeAsync(PEER_MAX_CONSECUTIVE_ERRORS * PEER_ERROR_RETRY_MS);
    const attempts = settleCalls().length;
    expect(attempts).toBe(PEER_MAX_CONSECUTIVE_ERRORS);
    await vi.advanceTimersByTimeAsync(LONG_UNAVAILABLE_MS);
    expect(settleCalls().length).toBe(attempts);

    sendMessage.mockImplementation((options: SendMessageOptions) =>
      options.onUserSegmentSaved?.("seg"),
    );
    const pendingBefore = pendingCalls();
    useModelStore.setState({ models: [MODEL], catalogStatus: "ready" });
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(pendingCalls()).toBe(pendingBefore + 1);
    expect(deliveredCount()).toBe(1);

    useModelStore.setState({ models: [MODEL], catalogStatus: "ready" });
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(pendingCalls()).toBe(pendingBefore + 1);
    dispose();
  });
});

describe("onModelCatalogReady", () => {
  it("只在非 ready → ready 的边沿回调", () => {
    const handler = vi.fn();
    const off = onModelCatalogReady(handler);
    useModelStore.setState({ catalogStatus: "ready" });
    useModelStore.setState({ catalogStatus: "ready", models: [MODEL] });
    expect(handler).toHaveBeenCalledTimes(1);
    useModelStore.setState({ catalogStatus: "unavailable" });
    useModelStore.setState({ catalogStatus: "empty" });
    expect(handler).toHaveBeenCalledTimes(1);
    useModelStore.setState({ catalogStatus: "ready" });
    expect(handler).toHaveBeenCalledTimes(2);
    off();
    useModelStore.setState({ catalogStatus: "unavailable" });
    useModelStore.setState({ catalogStatus: "ready" });
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
