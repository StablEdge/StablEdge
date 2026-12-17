import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceStateResponse } from "../generated/commands";
import { CMD } from "../platform/commands";
import { clearAccountScopeToken, installAccountScopeToken } from "../platform/accountScope";
import { WORKSPACE_SYNC_DEBOUNCE_MS } from "./workspaceSyncConstants";
import { resetThreadWorkspaceSyncForTests } from "./workspaceThreadSync";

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
const STATE = { workspaces: [] } as unknown as WorkspaceStateResponse;

function pushCalls(): unknown[][] {
  return invokeCmd.mock.calls.filter(
    ([cmd]) => cmd === CMD.WORKSPACE_SET_ACTIVE || cmd === CMD.WORKSPACE_SET_GLOBAL,
  );
}

async function sync(uuid: string | null): Promise<void> {
  const pending = useWorkspaceStore.getState().syncForThread(uuid);
  await vi.advanceTimersByTimeAsync(WORKSPACE_SYNC_DEBOUNCE_MS);
  await pending;
}

describe("workspaceStore.syncForThread 去重", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeCmd.mockReset();
    invokeCmd.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === CMD.WORKSPACE_GET_STATE ? STATE : null),
    );
    resetThreadWorkspaceSyncForTests();
    installAccountScopeToken(SCOPE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("uuid 与上次一致时直接返回，不再推送", async () => {
    await sync("ws-a");
    await sync("ws-a");
    expect(pushCalls()).toEqual([[CMD.WORKSPACE_SET_ACTIVE, { uuid: "ws-a", scopeToken: SCOPE }]]);
  });

  it("全局对话（null / 空串）同样按目标去重", async () => {
    await sync(null);
    await useWorkspaceStore.getState().syncForThread(undefined);
    expect(pushCalls()).toEqual([[CMD.WORKSPACE_SET_GLOBAL, { scopeToken: SCOPE }]]);
  });

  it("uuid 变化时照常推送", async () => {
    await sync("ws-a");
    await sync("ws-b");
    await sync(null);
    expect(pushCalls().map(([cmd, args]) => [cmd, (args as { uuid?: string }).uuid])).toEqual([
      [CMD.WORKSPACE_SET_ACTIVE, "ws-a"],
      [CMD.WORKSPACE_SET_ACTIVE, "ws-b"],
      [CMD.WORKSPACE_SET_GLOBAL, undefined],
    ]);
  });

  it("连续切换只推最后一次，所有调用方一起完成", async () => {
    const store = useWorkspaceStore.getState();
    const all = Promise.all([
      store.syncForThread("ws-a"),
      store.syncForThread("ws-b"),
      store.syncForThread("ws-c"),
    ]);
    await vi.advanceTimersByTimeAsync(WORKSPACE_SYNC_DEBOUNCE_MS);
    await all;
    expect(pushCalls()).toEqual([[CMD.WORKSPACE_SET_ACTIVE, { uuid: "ws-c", scopeToken: SCOPE }]]);
  });

  it("连续切换回到已同步的项目时不推送", async () => {
    await sync("ws-a");
    const store = useWorkspaceStore.getState();
    const all = Promise.all([store.syncForThread("ws-b"), store.syncForThread("ws-a")]);
    await vi.advanceTimersByTimeAsync(WORKSPACE_SYNC_DEBOUNCE_MS);
    await all;
    expect(pushCalls()).toHaveLength(1);
  });

  it("推送失败：调用方拿到错误，下次同一 uuid 会重推", async () => {
    invokeCmd.mockImplementationOnce(() => Promise.reject(new Error("push failed")));
    const failed = useWorkspaceStore.getState().syncForThread("ws-a");
    const assertion = expect(failed).rejects.toThrow("push failed");
    await vi.advanceTimersByTimeAsync(WORKSPACE_SYNC_DEBOUNCE_MS);
    await assertion;
    await sync("ws-a");
    expect(pushCalls()).toHaveLength(2);
  });

  it("账号代际变化后同一 uuid 会重推", async () => {
    await sync("ws-a");
    clearAccountScopeToken();
    installAccountScopeToken({ ...SCOPE, generation: SCOPE.generation + 1 });
    await sync("ws-a");
    expect(pushCalls()).toHaveLength(2);
  });

  it("手动切换项目后，切回原对话的项目会重推", async () => {
    await sync("ws-a");
    await useWorkspaceStore.getState().setActive("ws-b");
    await sync("ws-a");
    expect(pushCalls().map(([, args]) => (args as { uuid?: string }).uuid)).toEqual([
      "ws-a",
      "ws-b",
      "ws-a",
    ]);
  });
});
