import { beforeEach, describe, expect, it, vi } from "vitest";
import { gitSnapshotCache, clearWorkspaceCaches } from "../features/workspace-cache";
import { resetGitWorkspaceTracking, useGitStore } from "./gitStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const workspaceMock = vi.hoisted(() => ({
  state: null as {
    active_workspace: { uuid: string; path: string; kind: string } | null;
    projects_home: string | null;
  } | null,
  compositeMembers: {} as Record<string, { path: string; kind?: string }[]>,
}));

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: (e: unknown) => typeof e === "object" && e !== null && "code" in e },
}));
vi.mock("./workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({
      state: workspaceMock.state,
      compositeMembers: workspaceMock.compositeMembers,
    }),
  },
}));

function activate(uuid: string, path: string, kind = "project"): void {
  workspaceMock.state = { active_workspace: { uuid, path, kind }, projects_home: null };
}

function status(root: string, file: string, branch: string) {
  return {
    is_repo: true,
    repo_root: root,
    branch,
    user_name: null,
    has_remote: false,
    changes: [{ path: `${root}/${file}`, status: "modified" }],
    unavailable_reason: null,
  };
}

const initial = useGitStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  clearWorkspaceCaches();
  resetGitWorkspaceTracking();
  useGitStore.setState(initial, true);
  workspaceMock.compositeMembers = {};
  invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) =>
    status(args.root, "f.ts", args.root === "/one" ? "one-main" : "two-main"),
  );
});

describe("gitStore 按工作区缓存快照", () => {
  it("切回某个工作区时先同步显示缓存，再后台刷新", async () => {
    activate("p1", "/one");
    await useGitStore.getState().refresh("/one");
    activate("p2", "/two");
    await useGitStore.getState().refresh("/two");
    expect(useGitStore.getState().branch).toBe("two-main");

    activate("p1", "/one");
    let release: (value: unknown) => void = () => {};
    invokeCmdMock.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const pending = useGitStore.getState().refresh("/one");
    // 后台刷新还在途：已经显示 p1 的缓存，没有 p2 的任何条目。
    const shown = useGitStore.getState();
    expect(shown.branch).toBe("one-main");
    expect(shown.changedByPath).toEqual({ "/one/f.ts": "modified" });
    expect(Object.keys(shown.byMember)).toEqual(["/one"]);

    release(status("/one", "g.ts", "one-dev"));
    await pending;
    expect(useGitStore.getState().branch).toBe("one-dev");
    expect(useGitStore.getState().changedByPath).toEqual({ "/one/g.ts": "modified" });
  });

  it("切到没有缓存的工作区：立即清掉上一个工作区的状态", async () => {
    activate("p1", "/one");
    await useGitStore.getState().refresh("/one");
    activate("p2", "/two");
    let release: (value: unknown) => void = () => {};
    invokeCmdMock.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const pending = useGitStore.getState().refresh("/two");
    expect(useGitStore.getState().changedByPath).toEqual({});
    expect(useGitStore.getState().branch).toBeNull();
    release(status("/two", "f.ts", "two-main"));
    await pending;
    expect(useGitStore.getState().branch).toBe("two-main");
  });

  it("签名变了只作废对应工作区那一份，其它工作区的缓存保留", async () => {
    activate("p1", "/one");
    await useGitStore.getState().refresh("/one");
    activate("p2", "/two");
    await useGitStore.getState().refresh("/two");
    activate("p3", "/three");
    await useGitStore.getState().refresh("/three");
    expect(gitSnapshotCache.keys()).toEqual(["p1", "p2"]);

    // p1 被转成联调组：类型变了，旧快照不可用。
    activate("p1", "/one", "composite");
    let release: (value: unknown) => void = () => {};
    invokeCmdMock.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const pending = useGitStore.getState().refresh("/one");
    expect(useGitStore.getState().changedByPath).toEqual({});
    expect(gitSnapshotCache.keys()).toEqual(["p2", "p3"]);
    release(status("/one", "f.ts", "one-main"));
    await pending;

    activate("p2", "/two");
    await useGitStore.getState().refresh();
    expect(useGitStore.getState().branch).toBe("two-main");
  });

  it("工作区切走后才返回的旧响应不写进新工作区，也不写进缓存", async () => {
    activate("p1", "/one");
    let release: (value: unknown) => void = () => {};
    invokeCmdMock.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const pending = useGitStore.getState().refresh("/one");
    activate("p2", "/two");
    await useGitStore.getState().refresh("/two");
    release(status("/one", "late.ts", "one-main"));
    await pending;
    expect(Object.keys(useGitStore.getState().byMember)).toEqual(["/two"]);
    expect(gitSnapshotCache.keys()).toEqual([]);
  });
});
