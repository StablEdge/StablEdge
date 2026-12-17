import { describe, expect, it } from "vitest";

import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_LOCAL,
  WORKSPACE_KIND_SSH,
} from "../components/Layout/workspaceSidebar/constants";
import { isRemoteWorkspacePath } from "./remoteWorkspacePath";

type Slice = Parameters<typeof isRemoteWorkspacePath>[1];

const LOCAL_KIND = WORKSPACE_KIND_LOCAL;
const COMPOSITE_UUID = "c-1";

function single(kind: string, path: string): Slice {
  return {
    state: { active_workspace: { uuid: "w-1", kind, path } },
    compositeMembers: {},
  } as unknown as Slice;
}

function composite(members: { path: string; kind: string }[]): Slice {
  return {
    state: { active_workspace: { uuid: COMPOSITE_UUID, kind: WORKSPACE_KIND_COMPOSITE, path: "" } },
    compositeMembers: { [COMPOSITE_UUID]: members },
  } as unknown as Slice;
}

describe("isRemoteWorkspacePath", () => {
  it("单个 SSH 工作区：根下的路径算远端，前缀相同的兄弟目录不算", () => {
    const slice = single(WORKSPACE_KIND_SSH, "/srv/proj");
    expect(isRemoteWorkspacePath("/srv/proj/book.xlsx", slice)).toBe(true);
    expect(isRemoteWorkspacePath("/srv/projx/book.xlsx", slice)).toBe(false);
  });

  it("本机工作区、没有激活工作区：都不算远端", () => {
    expect(isRemoteWorkspacePath("C:\\w\\book.xlsx", single(LOCAL_KIND, "C:\\w"))).toBe(false);
    const none = { state: null, compositeMembers: {} } as unknown as Slice;
    expect(isRemoteWorkspacePath("/srv/proj/book.xlsx", none)).toBe(false);
  });

  it("联调组：落在 SSH 成员里算远端，落在本机成员里不算", () => {
    const slice = composite([
      { path: "C:\\w", kind: LOCAL_KIND },
      { path: "/srv/proj", kind: WORKSPACE_KIND_SSH },
    ]);
    expect(isRemoteWorkspacePath("/srv/proj/a/book.xlsx", slice)).toBe(true);
    expect(isRemoteWorkspacePath("C:\\w\\book.xlsx", slice)).toBe(false);
  });
});
