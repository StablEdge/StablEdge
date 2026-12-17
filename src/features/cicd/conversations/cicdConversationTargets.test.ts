import { describe, expect, it } from "vitest";
import type { WorkspaceInfo, WorkspaceStateResponse } from "../../../generated/commands";
import { WORKSPACE_KIND_LOCAL } from "../../../components/Layout/workspaceSidebar/constants";
import {
  activeLocalWorkspace,
  pickableWorkspaces,
  repoLabel,
  soleRepo,
} from "./cicdConversationTargets";

function ws(patch: Partial<WorkspaceInfo>): WorkspaceInfo {
  return { uuid: "ws-1", path: "D:\\proj", kind: WORKSPACE_KIND_LOCAL, ...patch } as WorkspaceInfo;
}

const state = (active: WorkspaceInfo | null) =>
  ({ active_workspace: active }) as unknown as WorkspaceStateResponse;

describe("activeLocalWorkspace", () => {
  it("只认本地项目；全局 / SSH 都要选项目", () => {
    expect(activeLocalWorkspace(state(ws({})))?.uuid).toBe("ws-1");
    expect(activeLocalWorkspace(state(null))).toBeNull();
    expect(activeLocalWorkspace(null)).toBeNull();
    expect(activeLocalWorkspace(state(ws({ kind: "ssh" })))).toBeNull();
  });
});

describe("soleRepo", () => {
  it("只有一个候选时直接用，没有或多个时要用户选", () => {
    expect(soleRepo(["D:\\proj"])).toBe("D:\\proj");
    expect(soleRepo([])).toBeNull();
    expect(soleRepo(["D:\\proj\\a", "D:\\proj\\b"])).toBeNull();
  });
});

describe("repoLabel", () => {
  it("项目根本身为空串，子仓库显示相对路径", () => {
    expect(repoLabel("D:\\proj", "D:\\proj")).toBe("");
    expect(repoLabel("D:\\proj\\", "d:\\PROJ")).toBe("");
    expect(repoLabel("D:\\proj", "D:\\proj\\apps\\web")).toBe("apps/web");
    expect(repoLabel("/home/me/proj", "/home/me/proj/api")).toBe("api");
  });

  it("不在项目根下（不应出现）时原样显示", () => {
    expect(repoLabel("D:\\proj", "D:\\projx\\a")).toBe("D:/projx/a");
  });
});

describe("pickableWorkspaces", () => {
  it("只列本地项目", () => {
    const list = [ws({ uuid: "a" }), ws({ uuid: "b", kind: "ssh" }), ws({ uuid: "c" })];
    expect(pickableWorkspaces(list).map((w) => w.uuid)).toEqual(["a", "c"]);
  });
});
