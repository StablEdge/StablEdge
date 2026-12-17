import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadLinkGroup, ThreadLinkSlave } from "./threadLinkApi";

const invokeCmd = vi.fn();
const listenHostEvent = vi.fn();

vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  return { ...actual, invokeCmd: (...args: unknown[]) => invokeCmd(...args) };
});
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: (...args: unknown[]) => listenHostEvent(...args),
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));

const { CommandError } = await import("../../../platform/invoke");
const { useThreadLinkStore, startThreadLinkSync } = await import("./threadLinkStore");
const { canLink, masterOf, applyGroup, allSlaveIds, groupOf } = await import("./threadLinkModel");
const { CMD } = await import("../../../platform/commands");
const { EVENT } = await import("../../../platform/events");

function slave(id: string, order: number, extra: Partial<ThreadLinkSlave> = {}): ThreadLinkSlave {
  return {
    thread_id: id,
    workspace_uuid: null,
    sort_order: order,
    created_at_ms: 1,
    cross_workspace: false,
    report_state: null,
    report_seq: 0,
    report_at_ms: null,
    ...extra,
  };
}

function group(master: string, slaves: ThreadLinkSlave[]): ThreadLinkGroup {
  return { master_thread_id: master, master_workspace_uuid: null, cross_workspace: false, slaves };
}

beforeEach(() => {
  invokeCmd.mockReset();
  listenHostEvent.mockReset();
  useThreadLinkStore.setState({ groups: {}, loaded: false, notice: null });
});

describe("threadLinkStore", () => {
  it("load 按主对话建索引并按 sort_order 排序", async () => {
    invokeCmd.mockResolvedValueOnce([group("m", [slave("b", 2), slave("a", 1)])]);
    await useThreadLinkStore.getState().load();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_LINK_LIST);
    const groups = useThreadLinkStore.getState().groups;
    expect(groups.m?.slaves.map((s) => s.thread_id)).toEqual(["a", "b"]);
  });

  it("link 用 camelCase 入参并带 scopeToken", async () => {
    invokeCmd.mockResolvedValueOnce(group("m", [slave("s", 0)]));
    expect(await useThreadLinkStore.getState().link("s", "m")).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_LINK_SET, {
      slaveThreadId: "s",
      masterThreadId: "m",
      scopeToken: "scope-1",
    });
    expect(masterOf(useThreadLinkStore.getState().groups, "s")).toBe("m");
  });

  it("前端预判不合法时不调宿主并给出提示", async () => {
    useThreadLinkStore.setState({ groups: { m: group("m", [slave("s", 0)]) } });
    expect(await useThreadLinkStore.getState().link("x", "s")).toBe(false);
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(useThreadLinkStore.getState().notice?.messageKey).toBe("masterSlave.error.depth");
  });

  it("宿主错误码映射为提示并重读", async () => {
    invokeCmd
      .mockRejectedValueOnce(
        new CommandError({ code: "THREAD_LINK_LIMIT", message: "x", retryable: false }),
      )
      .mockResolvedValueOnce([]);
    expect(await useThreadLinkStore.getState().link("s", "m")).toBe(false);
    expect(useThreadLinkStore.getState().notice?.messageKey).toBe("masterSlave.error.limit");
    await vi.waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_LINK_LIST));
  });

  it("存储失败（可重试）映射为保存失败提示", async () => {
    invokeCmd
      .mockRejectedValueOnce(
        new CommandError({ code: "THREAD_LINK_STORE_FAILED", message: "x", retryable: true }),
      )
      .mockResolvedValueOnce([]);
    expect(await useThreadLinkStore.getState().link("s", "m")).toBe(false);
    expect(useThreadLinkStore.getState().notice?.messageKey).toBe("masterSlave.error.storeFailed");
  });

  it("unlink / unlinkAll 带 token 并清本地", async () => {
    useThreadLinkStore.setState({ groups: { m: group("m", [slave("a", 0), slave("b", 1)]) } });
    invokeCmd.mockResolvedValue(undefined);
    await useThreadLinkStore.getState().unlink("a");
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.THREAD_LINK_REMOVE, {
      slaveThreadId: "a",
      scopeToken: "scope-1",
    });
    expect(useThreadLinkStore.getState().groups.m?.slaves).toHaveLength(1);
    await useThreadLinkStore.getState().unlinkAll("m");
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.THREAD_LINK_REMOVE_ALL, {
      masterThreadId: "m",
      scopeToken: "scope-1",
    });
    expect(useThreadLinkStore.getState().groups).toEqual({});
  });

  it("promote 移除旧主对话的组", async () => {
    useThreadLinkStore.setState({ groups: { m: group("m", [slave("a", 0), slave("b", 1)]) } });
    invokeCmd.mockResolvedValueOnce(group("a", [slave("m", 0), slave("b", 1)]));
    await useThreadLinkStore.getState().promote("a");
    const groups = useThreadLinkStore.getState().groups;
    expect(Object.keys(groups)).toEqual(["a"]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_LINK_PROMOTE, {
      slaveThreadId: "a",
      scopeToken: "scope-1",
    });
  });

  it("reorder 传 slaveThreadIds", async () => {
    invokeCmd.mockResolvedValueOnce(group("m", [slave("b", 0), slave("a", 1)]));
    await useThreadLinkStore.getState().reorder("m", ["b", "a"]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_LINK_REORDER, {
      masterThreadId: "m",
      slaveThreadIds: ["b", "a"],
      scopeToken: "scope-1",
    });
  });

  it("变更事件触发重读，取消后解除订阅", async () => {
    const unlisten = vi.fn();
    const handlers: Array<(e: { payload: unknown }) => void> = [];
    listenHostEvent.mockImplementation((_name: string, cb: (e: { payload: unknown }) => void) => {
      handlers.push(cb);
      return Promise.resolve(unlisten);
    });
    invokeCmd.mockResolvedValue([]);
    const stop = startThreadLinkSync();
    expect(listenHostEvent).toHaveBeenCalledWith(
      EVENT.HOST.THREAD_LINK_CHANGED,
      expect.any(Function),
    );
    const callsBefore = invokeCmd.mock.calls.length;
    handlers[0]?.({ payload: { master_thread_ids: ["m"] } });
    expect(invokeCmd.mock.calls.length).toBe(callsBefore + 1);
    stop();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalled());
  });
});

describe("threadLinkModel", () => {
  const groups = { m: group("m", [slave("a", 0)]) };

  it("canLink 覆盖自身、已从属、层级、上限", () => {
    expect(canLink(groups, "x", "x").reasonKey).toBe("masterSlave.error.self");
    expect(canLink(groups, "a", "m").reasonKey).toBe("masterSlave.error.already");
    expect(canLink(groups, "m", "x").reasonKey).toBe("masterSlave.error.depth");
    expect(canLink(groups, "x", "a").reasonKey).toBe("masterSlave.error.depth");
    const full = {
      m: group(
        "m",
        Array.from({ length: 12 }, (_, i) => slave(`s${i}`, i)),
      ),
    };
    expect(canLink(full, "x", "m").reasonKey).toBe("masterSlave.error.limit");
    expect(canLink(groups, "x", "m").ok).toBe(true);
  });

  it("applyGroup 把成员从别的组摘掉", () => {
    const next = applyGroup(
      { ...groups, n: group("n", [slave("b", 0)]) },
      group("m", [slave("a", 0), slave("b", 1)]),
    );
    expect(Object.keys(next)).toEqual(["m"]);
    expect(allSlaveIds(next)).toEqual(new Set(["a", "b"]));
    expect(groupOf(next, "b")?.master_thread_id).toBe("m");
  });
});
