import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServerSummary } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { summary } from "./__fixtures__/mcpFixtures";
import { MCP_LIST_RELOAD_DEBOUNCE_MS } from "./constantsList";
import { useMcpServers } from "./useMcpServers";

const invoke = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return Promise.resolve(() => undefined);
  }),
}));

const STATUS_PAYLOAD = { serverId: "srv-fs", name: "fs", status: "starting", lastError: null };
const CATALOG_PAYLOAD = { serverId: "srv-fs", newTools: 1, changedTools: 0, removedTools: 0 };
const POLICY_PAYLOAD = { enabled: true };

/** 一次启停常见的事件串：状态、目录、策略混在一起，共 5 条。 */
const BURST: Array<[string, unknown]> = [
  [EVENT.HOST.MCP_SERVER_STATUS, STATUS_PAYLOAD],
  [EVENT.HOST.MCP_CATALOG_CHANGED, CATALOG_PAYLOAD],
  [EVENT.HOST.MCP_SERVER_STATUS, { ...STATUS_PAYLOAD, status: "ready" }],
  [EVENT.HOST.MCP_POLICY_CHANGED, POLICY_PAYLOAD],
  [EVENT.HOST.MCP_CATALOG_CHANGED, CATALOG_PAYLOAD],
];

const listCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === CMD.MCP_LIST_SERVERS).length;

function fire(name: string, payload: unknown) {
  act(() => listeners.get(name)?.({ payload }));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("useMcpServers 重读合并", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    listeners.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("去抖窗口内连续 5 次事件只补发一次 mcp_list_servers，最后一次的结果落地", async () => {
    let calls = 0;
    invoke.mockImplementation((cmd: string) => {
      if (cmd !== CMD.MCP_LIST_SERVERS) return Promise.resolve(undefined);
      calls += 1;
      return Promise.resolve(calls === 1 ? [summary()] : [summary({ toolCount: 9 })]);
    });
    const { result } = renderHook(() => useMcpServers());
    await advance(0);
    expect(result.current.loaded).toBe(true);
    expect(listCalls()).toBe(1);

    for (const [name, payload] of BURST) fire(name, payload);
    await advance(MCP_LIST_RELOAD_DEBOUNCE_MS - 1);
    expect(listCalls()).toBe(1);
    await advance(1);
    expect(listCalls()).toBe(2);
    expect(result.current.servers[0]?.toolCount).toBe(9);
    expect(result.current.servers[0]?.status).toBe("ready");
    await advance(MCP_LIST_RELOAD_DEBOUNCE_MS * 2);
    expect(listCalls()).toBe(2);
  });

  it("请求飞行中再触发不并发，飞完后补发一次", async () => {
    const pending: Array<(list: McpServerSummary[]) => void> = [];
    invoke.mockImplementation((cmd: string) =>
      cmd === CMD.MCP_LIST_SERVERS
        ? new Promise<McpServerSummary[]>((resolve) => pending.push(resolve))
        : Promise.resolve(undefined),
    );
    const { result } = renderHook(() => useMcpServers());
    expect(listCalls()).toBe(1);

    fire(EVENT.HOST.MCP_CATALOG_CHANGED, CATALOG_PAYLOAD);
    await advance(MCP_LIST_RELOAD_DEBOUNCE_MS);
    fire(EVENT.HOST.MCP_POLICY_CHANGED, POLICY_PAYLOAD);
    await advance(MCP_LIST_RELOAD_DEBOUNCE_MS);
    let explicitDone = false;
    act(() => {
      void result.current.reload().then(() => {
        explicitDone = true;
      });
    });
    expect(listCalls()).toBe(1);

    await act(async () => {
      pending[0]([summary()]);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listCalls()).toBe(2);
    expect(explicitDone).toBe(false);

    await act(async () => {
      pending[1]([summary({ toolCount: 5 })]);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(explicitDone).toBe(true);
    expect(result.current.servers[0]?.toolCount).toBe(5);
    await advance(MCP_LIST_RELOAD_DEBOUNCE_MS * 2);
    expect(listCalls()).toBe(2);
  });

  it("卸载后到点的去抖不再请求", async () => {
    invoke.mockImplementation(() => Promise.resolve([summary()]));
    const { unmount } = renderHook(() => useMcpServers());
    await advance(0);
    fire(EVENT.HOST.MCP_POLICY_CHANGED, POLICY_PAYLOAD);
    unmount();
    await advance(MCP_LIST_RELOAD_DEBOUNCE_MS * 2);
    expect(listCalls()).toBe(1);
  });
});
