import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../../platform/log";
import { summary } from "./__fixtures__/mcpFixtures";
import { mcpApi } from "./mcpApi";
import { MCP_WARM_UP_LOG_TAG, useMcpWarmUp } from "./useMcpWarmUp";

vi.mock("./mcpApi", () => ({ mcpApi: { listTools: vi.fn() } }));
vi.mock("../../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const listTools = vi.mocked(mcpApi.listTools);
type ToolList = Awaited<ReturnType<typeof mcpApi.listTools>>;
const fresh = summary({ status: "idle", toolCount: 0, protocolHint: null });

/** 手动结算的 listTools：断言「预热中」再让它返回。 */
function deferred() {
  let settle: { resolve: () => void; reject: (e: Error) => void } | null = null;
  listTools.mockImplementation(
    () =>
      new Promise<ToolList>((resolve, reject) => {
        settle = { resolve: () => resolve([]), reject };
      }),
  );
  return () => settle;
}

describe("useMcpWarmUp", () => {
  beforeEach(() => {
    listTools.mockReset();
    vi.mocked(logger.warn).mockReset();
  });

  it("启用后调一次 listTools(id, true)；预热中标记，返回后清掉", async () => {
    const settle = deferred();
    const { result } = renderHook(() => useMcpWarmUp([fresh]));
    act(() => result.current.warmUp(fresh.id));
    expect(listTools).toHaveBeenCalledWith(fresh.id, true);
    expect(result.current.warmingIds.has(fresh.id)).toBe(true);
    await act(async () => settle()?.resolve());
    await waitFor(() => expect(result.current.warmingIds.size).toBe(0));
  });

  it("去重：预热未返回时再次调用不重复拉起", () => {
    deferred();
    const { result } = renderHook(() => useMcpWarmUp([fresh]));
    act(() => {
      result.current.warmUp(fresh.id);
      result.current.warmUp(fresh.id);
    });
    act(() => result.current.warmUp(fresh.id));
    expect(listTools).toHaveBeenCalledTimes(1);
  });

  it("跳过：正在启动或已有快照的服务器不预热", () => {
    const starting = summary({ id: "srv-a", status: "starting", toolCount: 0 });
    const synced = summary({ id: "srv-b", status: "idle" });
    const { result } = renderHook(() => useMcpWarmUp([starting, synced]));
    act(() => {
      result.current.warmUp(starting.id);
      result.current.warmUp(synced.id);
    });
    expect(listTools).not.toHaveBeenCalled();
    expect(result.current.warmingIds.size).toBe(0);
  });

  it("失败：只记日志、不抛错，并清掉预热标记", async () => {
    const settle = deferred();
    const { result } = renderHook(() => useMcpWarmUp([fresh]));
    act(() => result.current.warmUp(fresh.id));
    await act(async () => settle()?.reject(new Error("spawn failed")));
    await waitFor(() => expect(result.current.warmingIds.size).toBe(0));
    expect(logger.warn).toHaveBeenCalledWith(`${MCP_WARM_UP_LOG_TAG} failed:`, expect.any(Error));
  });
});
