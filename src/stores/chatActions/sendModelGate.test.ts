/**
 * 发送前的模型授权闸门：冷启动目录未就绪时先等目录再判断，不误报 MODEL_NOT_FOUND。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../features/chat/errors/errorNoticeFactory", () => ({
  withErrorNotice: (
    notices: Record<string, unknown>,
    input: { threadId: string; detail: unknown },
  ) => ({
    ...notices,
    [input.threadId]: { detail: input.detail },
  }),
}));

import { SEND_REJECT_REASON } from "../../entities/chat/segmentTypes";
import type { SendMessageOptions } from "../../entities/chat/types";
import { DAB_ERROR_CODE } from "../../entities/errors";
import { clearAccountScopeToken, resetAccountScopeForTest } from "../../platform/accountScope";
import { useModelStore } from "../modelStore";
import {
  MODEL_CATALOG_PRESEND_REFRESH_TIMEOUT_MS,
  MODEL_CATALOG_STALE_MS,
  noteCatalogLoaded,
  resetModelCatalogRefreshForTests,
  watchModelCatalogFreshness,
} from "../modelCatalogRefresh";
import {
  gateSendModel,
  MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS,
  MODEL_CATALOG_WAIT_TIMEOUT_MS,
  resetModelGateForTests,
} from "./sendModelGate";

const MODEL = { key: "claude", label: "Claude", displayName: "Claude" };
const SYSTEM_ORIGIN = "peer_message";

function harness(options: Partial<SendMessageOptions> = {}) {
  const state: Record<string, unknown> = {
    activeThreadId: "t-active",
    errorNoticeByThread: {},
  };
  const sendMessage = vi.fn();
  state.sendMessage = sendMessage;
  const set = (update: unknown) => {
    const patch = typeof update === "function" ? (update as (s: unknown) => object)(state) : update;
    Object.assign(state, patch);
  };
  const onRejected = vi.fn();
  const sendOptions = {
    threadId: "t1",
    content: "hi",
    onRejected,
    ...options,
  } as SendMessageOptions;
  const gate = () =>
    gateSendModel({
      options: sendOptions,
      requestedModelKey: "claude",
      generation: 0,
      set: set as never,
      get: (() => state) as never,
    });
  const noticeCode = () =>
    (state.errorNoticeByThread as Record<string, { detail: { code: string } }>).t1?.detail.code;
  return { gate, sendMessage, onRejected, noticeCode, sendOptions };
}

type CatalogOutcome = { models: (typeof MODEL)[]; status: "ready" | "unavailable" };

/** 让 loadModels 挂起，返回手动结束它的函数（结束时写入给定目录结果）。 */
function deferLoadModels(): (result: CatalogOutcome) => void {
  let finish: () => void = () => undefined;
  let outcome: CatalogOutcome = { models: [], status: "unavailable" };
  const loadModels = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          useModelStore.setState({ models: outcome.models, catalogStatus: outcome.status });
          resolve();
        };
      }),
  );
  useModelStore.setState({ loadModels });
  return (result) => {
    outcome = result;
    finish();
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetModelGateForTests();
  resetModelCatalogRefreshForTests();
  useModelStore.setState({ models: [], catalogStatus: "idle", loading: false });
});

afterEach(() => {
  vi.useRealTimers();
  resetAccountScopeForTest();
});

describe("gateSendModel", () => {
  it("目录已有该模型时直接放行", () => {
    useModelStore.setState({ models: [MODEL], catalogStatus: "ready" });
    const { gate, onRejected } = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(gate()).toBe(false);
    expect(onRejected).not.toHaveBeenCalled();
  });

  it("models=[] 且 idle 时系统轮先等目录，ready 后以同样参数重入发送", async () => {
    const finish = deferLoadModels();
    const { gate, sendMessage, onRejected, sendOptions } = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(gate()).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(useModelStore.getState().loadModels).toHaveBeenCalledTimes(1);

    finish({ models: [MODEL], status: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(onRejected).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith({
      ...sendOptions,
      threadId: "t1",
      modelKey: "claude",
    });
  });

  it("用户发送等完目录仍 unavailable 时报目录暂不可用，不报 MODEL_NOT_FOUND", async () => {
    const finish = deferLoadModels();
    const { gate, sendMessage, onRejected, noticeCode } = harness();
    expect(gate()).toBe(true);
    finish({ models: [], status: "unavailable" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(onRejected).toHaveBeenCalledWith();
    expect(noticeCode()).toBe(DAB_ERROR_CODE.MODEL_POLICY_UNAVAILABLE);
  });

  it("系统轮等完目录仍 unavailable：带 MODEL_CATALOG_PENDING 软拒绝，不写错误通知", async () => {
    const finish = deferLoadModels();
    const { gate, sendMessage, onRejected, noticeCode } = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(gate()).toBe(true);
    finish({ models: [], status: "unavailable" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(onRejected).toHaveBeenCalledWith(SEND_REJECT_REASON.MODEL_CATALOG_PENDING);
    expect(noticeCode()).toBeUndefined();
  });

  it("系统轮遇到已是 unavailable 的目录先刷新，ready 后重入发送", async () => {
    useModelStore.setState({ catalogStatus: "unavailable" });
    const finish = deferLoadModels();
    const { gate, sendMessage, onRejected, noticeCode } = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(gate()).toBe(true);
    expect(useModelStore.getState().loadModels).toHaveBeenCalledTimes(1);
    finish({ models: [MODEL], status: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(onRejected).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(noticeCode()).toBeUndefined();
  });

  it("系统轮刷新节流：间隔内再遇 unavailable 直接软拒绝、不再刷新，过了间隔再刷新", async () => {
    const finish = deferLoadModels();
    const first = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(first.gate()).toBe(true);
    finish({ models: [], status: "unavailable" });
    await vi.advanceTimersByTimeAsync(0);
    const loadModels = useModelStore.getState().loadModels;
    expect(loadModels).toHaveBeenCalledTimes(1);

    const second = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(second.gate()).toBe(true);
    expect(loadModels).toHaveBeenCalledTimes(1);
    expect(second.onRejected).toHaveBeenCalledWith(SEND_REJECT_REASON.MODEL_CATALOG_PENDING);
    expect(second.noticeCode()).toBeUndefined();

    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_SYSTEM_REFRESH_INTERVAL_MS);
    const third = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(third.gate()).toBe(true);
    expect(loadModels).toHaveBeenCalledTimes(2);
  });

  it("系统轮等目录超时：软拒绝，不写错误通知", async () => {
    deferLoadModels();
    const { gate, sendMessage, onRejected, noticeCode } = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(gate()).toBe(true);
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_WAIT_TIMEOUT_MS);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(onRejected).toHaveBeenCalledWith(SEND_REJECT_REASON.MODEL_CATALOG_PENDING);
    expect(noticeCode()).toBeUndefined();
  });

  it("用户发送等目录超时报目录暂不可用", async () => {
    deferLoadModels();
    const { gate, sendMessage, onRejected, noticeCode } = harness();
    expect(gate()).toBe(true);
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_WAIT_TIMEOUT_MS);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(noticeCode()).toBe(DAB_ERROR_CODE.MODEL_POLICY_UNAVAILABLE);
  });

  it("用户发送不受系统轮刷新节流影响：刚刷新过仍再刷新一次", async () => {
    const finish = deferLoadModels();
    expect(harness({ systemOrigin: SYSTEM_ORIGIN }).gate()).toBe(true);
    finish({ models: [], status: "unavailable" });
    await vi.advanceTimersByTimeAsync(0);
    const { gate, onRejected } = harness();
    expect(gate()).toBe(true);
    expect(useModelStore.getState().loadModels).toHaveBeenCalledTimes(2);
    expect(onRejected).not.toHaveBeenCalled();
  });

  it("目录 ready 但确实没有这个 key 时仍报 MODEL_NOT_FOUND，不等待", () => {
    const loadModels = vi.fn(() => Promise.resolve());
    useModelStore.setState({
      models: [{ ...MODEL, key: "qwen" }],
      catalogStatus: "ready",
      loadModels,
    });
    const { gate, onRejected, noticeCode } = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(gate()).toBe(true);
    expect(loadModels).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(noticeCode()).toBe(DAB_ERROR_CODE.MODEL_NOT_FOUND);
  });

  it("用户手动发送遇到 unavailable 目录先刷新一次再判断", async () => {
    useModelStore.setState({ catalogStatus: "unavailable" });
    const finish = deferLoadModels();
    const { gate, sendMessage, onRejected } = harness();
    expect(gate()).toBe(true);
    expect(useModelStore.getState().loadModels).toHaveBeenCalledTimes(1);
    finish({ models: [MODEL], status: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(onRejected).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("等目录期间切了账号：不重入发送，带 ACCOUNT_SWITCHED 立即拒发，不写错误通知", async () => {
    const finish = deferLoadModels();
    const { gate, sendMessage, onRejected, noticeCode } = harness({ systemOrigin: SYSTEM_ORIGIN });
    expect(gate()).toBe(true);
    clearAccountScopeToken();
    finish({ models: [MODEL], status: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(onRejected).toHaveBeenCalledWith(SEND_REJECT_REASON.ACCOUNT_SWITCHED);
    expect(noticeCode()).toBeUndefined();
  });
});

describe("gateSendModel 发前刷新（目录太旧 / 窗口回到前台）", () => {
  beforeEach(() => {
    watchModelCatalogFreshness();
    resetModelCatalogRefreshForTests();
    useModelStore.setState({ models: [MODEL], catalogStatus: "ready" });
    noteCatalogLoaded(Date.now() - MODEL_CATALOG_STALE_MS);
  });

  it("用户发送遇到太旧的目录：先刷新再重入，重入不钉模型", async () => {
    const finish = deferLoadModels();
    const { gate, sendMessage, onRejected, sendOptions } = harness();
    expect(gate()).toBe(true);
    expect(useModelStore.getState().loadModels).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();

    finish({ models: [MODEL], status: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(onRejected).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith({ ...sendOptions, threadId: "t1" });
  });

  it("刷新超时也照常发，不让用户干等", async () => {
    deferLoadModels();
    const { gate, sendMessage } = harness();
    expect(gate()).toBe(true);
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_PRESEND_REFRESH_TIMEOUT_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("消费一次后重入的那次发送直接放行", async () => {
    const finish = deferLoadModels();
    expect(harness().gate()).toBe(true);
    finish({ models: [MODEL], status: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    const again = harness();
    expect(again.gate()).toBe(false);
    expect(useModelStore.getState().loadModels).toHaveBeenCalledTimes(1);
  });

  it("系统轮不做发前刷新", () => {
    const loadModels = vi.fn(() => Promise.resolve());
    useModelStore.setState({ loadModels });
    expect(harness({ systemOrigin: SYSTEM_ORIGIN }).gate()).toBe(false);
    expect(loadModels).not.toHaveBeenCalled();
  });
});
