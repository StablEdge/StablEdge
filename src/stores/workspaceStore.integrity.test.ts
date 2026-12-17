import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceReconcilePlan } from "../generated/commands";
import { CMD } from "../platform/commands";
import { installAccountScopeToken } from "../platform/accountScope";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

import { useWorkspaceStore } from "./workspaceStore";

const SCOPE_A = {
  authTenantId: "tenant-a",
  principalKey: "principal-a",
  storageTenantKey: "storage-tenant-a",
  storageUserKey: "storage-user-a",
  generation: 1,
};

const SCOPE_B = {
  authTenantId: "tenant-b",
  principalKey: "principal-b",
  storageTenantKey: "storage-tenant-b",
  storageUserKey: "storage-user-b",
  generation: 2,
};

const PLAN: WorkspaceReconcilePlan = {
  action: "rebind",
  canonicalPath: "C:/demo",
  requestedName: "Demo",
  existingNames: ["Old Demo"],
  markerUuid: "marker-workspace",
  proposedUuid: "marker-workspace",
  sourceUuid: "old-workspace",
  boundThreadCount: 1,
  orphanThreadCount: 0,
  requiresConfirmation: true,
  conflictUuids: [],
};

describe("workspaceStore integrity report", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    installAccountScopeToken(SCOPE_A);
    useWorkspaceStore.setState({
      integrityReport: null,
      integrityError: null,
    });
  });

  it("preview 和 confirm 始终复用同一个账号作用域令牌", async () => {
    invokeCmd.mockResolvedValueOnce(PLAN);
    const scopedPlan = await useWorkspaceStore.getState().previewReconcile("C:/demo", "Demo");
    expect(scopedPlan).toEqual({ plan: PLAN, scopeToken: SCOPE_A });
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.WORKSPACE_RECONCILE_PREVIEW, {
      path: "C:/demo",
      name: "Demo",
      scopeToken: SCOPE_A,
    });

    installAccountScopeToken(SCOPE_B);
    invokeCmd.mockRejectedValueOnce(new Error("SCOPE_STALE"));

    await expect(useWorkspaceStore.getState().confirmReconcile(scopedPlan, true)).rejects.toThrow(
      "SCOPE_STALE",
    );
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.WORKSPACE_RECONCILE_CONFIRM, {
      request: { plan: PLAN, confirmed: true, restoreArchived: false },
      scopeToken: SCOPE_A,
    });
  });

  it("记录查询错误且不产生未处理拒绝", async () => {
    invokeCmd.mockRejectedValue(new Error("integrity unavailable"));

    await expect(useWorkspaceStore.getState().loadIntegrityReport()).resolves.toBeUndefined();

    expect(useWorkspaceStore.getState().integrityError).toBe("integrity unavailable");
    expect(useWorkspaceStore.getState().integrityReport).toBeNull();
  });

  it("成功后清除旧错误并保存权威孤儿清单", async () => {
    const report = {
      orphanThreads: [
        {
          id: "thread-orphan",
          title: "Orphan",
          workspaceUuid: "workspace-missing",
          updatedAt: "1",
        },
      ],
      workspaceThreadMismatchCount: 1,
      danglingOutputCount: 0,
      danglingMemberCount: 0,
    };
    useWorkspaceStore.setState({ integrityError: "old error" });
    invokeCmd.mockResolvedValue(report);

    await useWorkspaceStore.getState().loadIntegrityReport();

    expect(useWorkspaceStore.getState().integrityReport).toEqual(report);
    expect(useWorkspaceStore.getState().integrityError).toBeNull();
  });
});
