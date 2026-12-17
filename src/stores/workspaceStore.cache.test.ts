import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo, WorkspaceStateResponse } from "../generated/commands";
import { CMD } from "../platform/commands";
import { installAccountScopeToken } from "../platform/accountScope";
import {
  clearWorkspaceCaches,
  gitSnapshotCache,
  workspaceTreeCache,
} from "../features/workspace-cache";
import type { MemberGitSnapshot } from "./gitStatusSnapshot";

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

function ws(uuid: string): WorkspaceInfo {
  return { uuid, name: uuid } as WorkspaceInfo;
}

function seed(uuid: string): void {
  workspaceTreeCache.view(uuid).set(`/${uuid}`, []);
  gitSnapshotCache.save(uuid, {
    signature: `project:${uuid}`,
    byMember: { [`/${uuid}`]: { memberRoot: `/${uuid}` } as MemberGitSnapshot },
    lastRoot: `/${uuid}`,
  });
}

describe("workspaceStore 与按工作区缓存", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    installAccountScopeToken(SCOPE);
    clearWorkspaceCaches();
    seed("a");
    seed("b");
  });

  it("删除工作区时丢掉它的文件树与 git 缓存", async () => {
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.WORKSPACE_GET_STATE
        ? ({ workspaces: [ws("b")], active_workspace: null } as unknown as WorkspaceStateResponse)
        : null,
    );
    await useWorkspaceStore.getState().deleteProject("a");
    expect(workspaceTreeCache.workspaceKeys()).toEqual(["b"]);
    expect(gitSnapshotCache.keys()).toEqual(["b"]);
  });

  it("工作区列表里已经没有的工作区（别的窗口删掉的）在刷新列表时一并清掉", async () => {
    invokeCmd.mockResolvedValue({
      workspaces: [ws("a")],
      active_workspace: null,
    } as unknown as WorkspaceStateResponse);
    await useWorkspaceStore.getState().load();
    expect(workspaceTreeCache.workspaceKeys()).toEqual(["a"]);
    expect(gitSnapshotCache.keys()).toEqual(["a"]);
  });
});
