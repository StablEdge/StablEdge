import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo, WorkspaceStateResponse } from "../generated/commands";
import { CMD } from "../platform/commands";
import { installAccountScopeToken } from "../platform/accountScope";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

import { useWorkspaceStore } from "./workspaceStore";

const SCOPE = {
  authTenantId: "tenant-a",
  principalKey: "principal-a",
  storageTenantKey: "storage-tenant-a",
  storageUserKey: "storage-user-a",
  generation: 1,
};

function ws(uuid: string, pinned = false): WorkspaceInfo {
  return { uuid, name: uuid, is_pinned: pinned } as WorkspaceInfo;
}

const INITIAL = {
  workspaces: [ws("p1", true), ws("a"), ws("b")],
} as WorkspaceStateResponse;

function order(): string[] {
  return (useWorkspaceStore.getState().state?.workspaces ?? []).map((item) => item.uuid);
}

describe("workspaceStore.setOrder", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    installAccountScopeToken(SCOPE);
    useWorkspaceStore.setState({ state: INITIAL });
  });

  it("乐观更新本地顺序并以完整 uuid 顺序 + 作用域令牌调用命令", async () => {
    let resolveInvoke: (value: null) => void = () => {};
    invokeCmd.mockImplementation(() => new Promise<null>((resolve) => (resolveInvoke = resolve)));

    const pending = useWorkspaceStore.getState().setOrder(["p1", "b", "a"]);
    // 宿主还没回，本地已经是新顺序。
    expect(order()).toEqual(["p1", "b", "a"]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.WORKSPACE_SET_ORDER, {
      uuids: ["p1", "b", "a"],
      scopeToken: SCOPE,
    });

    resolveInvoke(null);
    await pending;
    expect(order()).toEqual(["p1", "b", "a"]);
    expect(invokeCmd).toHaveBeenCalledTimes(1);
  });

  it("写入失败：回滚到原顺序、重拉权威状态并抛出错误", async () => {
    const fresh = { workspaces: [ws("p1", true), ws("a"), ws("b")] } as WorkspaceStateResponse;
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.WORKSPACE_SET_ORDER
        ? Promise.reject(new Error("write failed"))
        : Promise.resolve(fresh),
    );

    await expect(useWorkspaceStore.getState().setOrder(["p1", "b", "a"])).rejects.toThrow(
      "write failed",
    );
    expect(order()).toEqual(["p1", "a", "b"]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.WORKSPACE_GET_STATE);
    expect(useWorkspaceStore.getState().state).toBe(fresh);
  });
});
