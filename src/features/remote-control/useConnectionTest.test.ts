// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getConnectorStatus: vi.fn(),
  getAccountInboundStatus: vi.fn(),
  restartConnector: vi.fn(),
}));

vi.mock("../../api/channel", () => ({
  getConnectorStatus: mocks.getConnectorStatus,
  getAccountInboundStatus: mocks.getAccountInboundStatus,
  restartConnector: mocks.restartConnector,
}));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  CONNECTION_TEST_POLL_MS,
  CONNECTION_TEST_TIMEOUT_MS,
  useConnectionTest,
  type ConnectionTestState,
} from "./useConnectionTest";

const status = (state: string, error_code: string | null = null) => ({ state, error_code });

/** 推进假时钟直到 `run()` 落定；每一步都让出微任务，轮询里的 await 才能往下走。 */
async function settle(promise: Promise<ConnectionTestState>, budgetMs: number) {
  let result: ConnectionTestState | null = null;
  void promise.then((value) => (result = value));
  for (
    let elapsed = 0;
    elapsed <= budgetMs && result === null;
    elapsed += CONNECTION_TEST_POLL_MS
  ) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONNECTION_TEST_POLL_MS);
    });
  }
  return result as ConnectionTestState | null;
}

describe("useConnectionTest", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.restartConnector.mockResolvedValue(status("starting"));
    mocks.getAccountInboundStatus.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("连续两次健康算成功：重启一次连接器，结论落到 state", async () => {
    mocks.getConnectorStatus.mockResolvedValue(status("healthy"));
    const { result } = renderHook(() => useConnectionTest("telegram", "bot"));

    let pending!: Promise<ConnectionTestState>;
    act(() => {
      pending = result.current.run();
    });
    expect(result.current.state).toEqual({ phase: "running" });
    const verdict = await settle(pending, CONNECTION_TEST_TIMEOUT_MS);

    expect(verdict).toEqual({ phase: "ok" });
    expect(result.current.state).toEqual({ phase: "ok" });
    expect(mocks.restartConnector).toHaveBeenCalledTimes(1);
    // 一次健康不算数：至少看了两眼。
    expect(mocks.getConnectorStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("一直在启动中：10 秒到点报超时", async () => {
    mocks.getConnectorStatus.mockResolvedValue(status("starting"));
    const { result } = renderHook(() => useConnectionTest("telegram", "bot"));

    let pending!: Promise<ConnectionTestState>;
    act(() => {
      pending = result.current.run();
    });
    // 超时之前不能有结论。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONNECTION_TEST_TIMEOUT_MS - 2 * CONNECTION_TEST_POLL_MS);
    });
    expect(result.current.state).toEqual({ phase: "running" });
    const verdict = await settle(pending, 4 * CONNECTION_TEST_POLL_MS);

    expect(verdict).toEqual({ phase: "timeout" });
    expect(result.current.state).toEqual({ phase: "timeout" });
  });

  it("这个账号上报了问题码：立刻失败并带码", async () => {
    mocks.getConnectorStatus.mockResolvedValue(status("healthy"));
    mocks.getAccountInboundStatus.mockResolvedValue([
      { provider: "telegram", account_id: "bot", error_code: "CHANNEL_PROVIDER_AUTH_FAILED" },
    ]);
    const { result } = renderHook(() => useConnectionTest("telegram", "bot"));

    let pending!: Promise<ConnectionTestState>;
    act(() => {
      pending = result.current.run();
    });
    const verdict = await settle(pending, CONNECTION_TEST_POLL_MS);

    expect(verdict).toEqual({ phase: "fail", code: "CHANNEL_PROVIDER_AUTH_FAILED" });
    expect(result.current.state).toEqual({ phase: "fail", code: "CHANNEL_PROVIDER_AUTH_FAILED" });
  });

  it("别的账号的问题码不算这个账号失败", async () => {
    mocks.getConnectorStatus.mockResolvedValue(status("healthy"));
    mocks.getAccountInboundStatus.mockResolvedValue([
      { provider: "lark", account_id: "other", error_code: "CHANNEL_PROVIDER_AUTH_FAILED" },
    ]);
    const { result } = renderHook(() => useConnectionTest("telegram", "bot"));

    let pending!: Promise<ConnectionTestState>;
    act(() => {
      pending = result.current.run();
    });
    expect(await settle(pending, CONNECTION_TEST_TIMEOUT_MS)).toEqual({ phase: "ok" });
  });

  it("重启连接器本身抛错：失败，reset 回到 idle", async () => {
    mocks.restartConnector.mockRejectedValue({ code: "CHANNEL_CONNECTOR_START_FAILED" });
    const { result } = renderHook(() => useConnectionTest("telegram", "bot"));

    let verdict: ConnectionTestState | null = null;
    await act(async () => {
      verdict = await result.current.run();
    });
    expect(verdict).toMatchObject({ phase: "fail" });
    expect(result.current.state.phase).toBe("fail");

    act(() => result.current.reset());
    expect(result.current.state).toEqual({ phase: "idle" });
  });

  it("显式给的目标优先于 hook 参数（向导里账号 ID 建号后才知道）", async () => {
    mocks.getConnectorStatus.mockResolvedValue(status("healthy"));
    mocks.getAccountInboundStatus.mockResolvedValue([
      {
        provider: "wechat",
        account_id: "bot@im.bot",
        error_code: "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE",
      },
    ]);
    const { result } = renderHook(() => useConnectionTest("wechat", ""));

    let pending!: Promise<ConnectionTestState>;
    act(() => {
      pending = result.current.run({ provider: "wechat", accountId: "bot@im.bot" });
    });
    expect(await settle(pending, CONNECTION_TEST_POLL_MS)).toEqual({
      phase: "fail",
      code: "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE",
    });
  });
});
