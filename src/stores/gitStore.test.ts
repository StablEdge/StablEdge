import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import { GIT_REFRESH_MIN_INTERVAL_MS } from "./gitRefreshConstants";
import { useGitStore } from "./gitStore";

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
  CommandError: {
    is: (e: unknown) => typeof e === "object" && e !== null && "code" in e,
  },
}));

vi.mock("./workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({
      state: workspaceMock.state,
      compositeMembers: workspaceMock.compositeMembers,
    }),
  },
}));

function statusResponse(
  root: string,
  changes: { path: string; status: "modified" | "untracked" | "added" }[],
  extras?: { is_repo?: boolean; branch?: string | null; user_name?: string | null },
) {
  return {
    is_repo: extras?.is_repo ?? true,
    repo_root: extras?.is_repo === false ? null : root,
    branch: extras?.branch ?? "main",
    user_name: extras?.user_name ?? "Ada",
    has_remote: true,
    changes,
    unavailable_reason: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  workspaceMock.state = null;
  workspaceMock.compositeMembers = {};
  useGitStore.setState({
    changedByPath: {},
    byMember: {},
    lastRoot: null,
    isRepo: false,
    branch: null,
    userName: null,
    hasRemote: false,
    unavailableReason: null,
    version: 0,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("gitStore.refresh", () => {
  it("maps changes to an absolute-path map on success", async () => {
    invokeCmdMock.mockResolvedValue(
      statusResponse("/ws", [
        { path: "/ws/a.ts", status: "modified" },
        { path: "/ws/b.ts", status: "untracked" },
      ]),
    );
    await useGitStore.getState().refresh("/ws");
    const s = useGitStore.getState();
    expect(s.isRepo).toBe(true);
    expect(s.lastRoot).toBe("/ws");
    expect(s.branch).toBe("main");
    expect(s.userName).toBe("Ada");
    expect(s.changedByPath).toEqual({ "/ws/a.ts": "modified", "/ws/b.ts": "untracked" });
  });

  it("clears changes when the directory is not a repo", async () => {
    useGitStore.setState({ changedByPath: { "/ws/old.ts": "modified" } });
    invokeCmdMock.mockResolvedValue({
      is_repo: false,
      repo_root: null,
      changes: [],
      unavailable_reason: null,
    });
    await useGitStore.getState().refresh("/ws");
    expect(useGitStore.getState().changedByPath).toEqual({});
    expect(useGitStore.getState().isRepo).toBe(false);
  });

  it("范围外或已不存在的根：丢掉它的快照，只记 warn 不记 error", async () => {
    invokeCmdMock.mockResolvedValueOnce(
      statusResponse("/ws", [{ path: "/ws/a.ts", status: "modified" }]),
    );
    await useGitStore.getState().refresh("/ws");
    expect(Object.keys(useGitStore.getState().byMember)).toEqual(["/ws"]);

    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    for (const code of ["GIT_STATUS_PATH_NOT_ALLOWED", "GIT_STATUS_INVALID_ROOT"]) {
      warnSpy.mockClear();
      useGitStore.setState({ byMember: {}, lastRoot: null });
      invokeCmdMock.mockResolvedValueOnce(
        statusResponse("/ws", [{ path: "/ws/a.ts", status: "modified" }]),
      );
      await useGitStore.getState().refresh("/ws");
      invokeCmdMock.mockRejectedValueOnce({ code, message: "gone" });
      await useGitStore.getState().refresh("/ws");
      const s = useGitStore.getState();
      expect(s.byMember).toEqual({});
      expect(s.lastRoot).toBeNull();
      expect(s.changedByPath).toEqual({});
      expect(warnSpy).toHaveBeenCalledTimes(1);
    }
    expect(errorSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("其它刷新失败保留原快照", async () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    invokeCmdMock.mockResolvedValueOnce(
      statusResponse("/ws", [{ path: "/ws/a.ts", status: "modified" }]),
    );
    await useGitStore.getState().refresh("/ws");
    invokeCmdMock.mockRejectedValueOnce({ code: "GIT_STATUS_EXEC_FAILED", message: "boom" });
    await useGitStore.getState().refresh("/ws");
    expect(Object.keys(useGitStore.getState().byMember)).toEqual(["/ws"]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it("records unavailable_reason when git is unavailable", async () => {
    invokeCmdMock.mockResolvedValue({
      is_repo: false,
      repo_root: null,
      changes: [],
      unavailable_reason: "git_not_found",
    });
    await useGitStore.getState().refresh("/ws");
    expect(useGitStore.getState().unavailableReason).toBe("git_not_found");
  });

  it("does not pollute existing state on command error", async () => {
    useGitStore.setState({
      changedByPath: { "/ws/a.ts": "modified" },
      lastRoot: "/ws",
      isRepo: true,
    });
    invokeCmdMock.mockRejectedValue(new Error("boom"));
    await useGitStore.getState().refresh("/ws");
    // 既有 diff 状态保留，不被一次瞬时失败抹掉。
    expect(useGitStore.getState().changedByPath).toEqual({ "/ws/a.ts": "modified" });
  });

  it("reuses lastRoot when called without an argument", async () => {
    invokeCmdMock.mockResolvedValue({
      is_repo: true,
      repo_root: "/ws",
      changes: [],
      unavailable_reason: null,
    });
    useGitStore.setState({ lastRoot: "/ws" });
    await useGitStore.getState().refresh();
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.GIT_STATUS, { root: "/ws" });
  });

  it("no-ops when no root is known", async () => {
    await useGitStore.getState().refresh();
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("keeps other members when one member is refreshed", async () => {
    invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) => {
      if (args.root === "/a") {
        return statusResponse("/a", [{ path: "/a/a.ts", status: "modified" }], { branch: "main" });
      }
      return statusResponse("/b", [{ path: "/b/b.ts", status: "untracked" }], { branch: "dev" });
    });
    await useGitStore.getState().refresh("/a");
    await useGitStore.getState().refresh("/b");
    expect(useGitStore.getState().changedByPath).toEqual({
      "/a/a.ts": "modified",
      "/b/b.ts": "untracked",
    });
    invokeCmdMock.mockResolvedValueOnce(
      statusResponse("/a", [{ path: "/a/new.ts", status: "added" }], { branch: "main" }),
    );
    await useGitStore.getState().refresh("/a");
    const state = useGitStore.getState();
    expect(state.changedByPath).toEqual({
      "/a/new.ts": "added",
      "/b/b.ts": "untracked",
    });
    expect(state.snapshotForPath("/a/new.ts")?.branch).toBe("main");
    expect(state.snapshotForPath("/b/b.ts")?.branch).toBe("dev");
  });

  it("routes nested files to the longest member root", async () => {
    invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) =>
      statusResponse(args.root, [{ path: `${args.root}/f.ts`, status: "modified" }], {
        branch: args.root.endsWith("repo") ? "inner" : "outer",
      }),
    );
    await useGitStore.getState().refresh("D:\\ws\\parent");
    await useGitStore.getState().refresh("D:\\ws\\parent\\repo");
    const git = useGitStore.getState();
    expect(git.snapshotForPath("D:\\ws\\parent\\repo\\src\\a.ts")?.branch).toBe("inner");
    expect(git.repoRootForPath("D:\\ws\\parent\\plugin\\x.ts")).toBe("D:\\ws\\parent");
    expect(git.repoRootForPath("d:/ws/parent/repo/src/a.ts")?.replace(/\\/g, "/")).toMatch(
      /parent\/repo$/i,
    );
  });

  it("刷新项目根时一并刷新其下的子仓库，焦点根仍是项目根", async () => {
    invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) => {
      if (args.root === "D:\\proj") {
        return {
          ...statusResponse("D:\\proj", [], { is_repo: false }),
          nested_repo_roots: ["D:\\proj\\web", "D:\\proj\\api"],
        };
      }
      return statusResponse(args.root, [{ path: `${args.root}\\f.ts`, status: "modified" }], {
        branch: args.root.endsWith("api") ? "dev" : "main",
      });
    });

    await useGitStore.getState().refresh("D:\\proj");

    const git = useGitStore.getState();
    expect(invokeCmdMock).toHaveBeenCalledTimes(3);
    expect(git.lastRoot).toBe("D:\\proj");
    expect(git.snapshotForPath("D:\\proj\\api\\src\\a.ts")?.branch).toBe("dev");
    expect(git.snapshotForPath("D:\\proj\\web\\a.ts")?.branch).toBe("main");
    expect(git.repoRootForPath("D:\\proj\\api\\src\\a.ts")).toBe("D:\\proj\\api");
    expect(git.changedByPath).toEqual({
      "D:\\proj\\web\\f.ts": "modified",
      "D:\\proj\\api\\f.ts": "modified",
    });
  });

  it("子仓库被移走后清掉它的快照", async () => {
    let nested = ["D:\\proj\\web", "D:\\proj\\api"];
    invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) =>
      args.root === "D:\\proj"
        ? { ...statusResponse("D:\\proj", [], { is_repo: false }), nested_repo_roots: nested }
        : statusResponse(args.root, [{ path: `${args.root}\\f.ts`, status: "modified" }]),
    );
    await useGitStore.getState().refresh("D:\\proj");
    nested = ["D:\\proj\\web"];
    await useGitStore.getState().refresh("D:\\proj");

    const git = useGitStore.getState();
    expect(git.snapshotForPath("D:\\proj\\api\\f.ts")?.isRepo).toBe(false);
    expect(git.changedByPath).toEqual({ "D:\\proj\\web\\f.ts": "modified" });
  });

  it("refreshes every local composite member and skips SSH", async () => {
    workspaceMock.state = {
      active_workspace: { uuid: "g1", path: "/ws", kind: "composite" },
      projects_home: null,
    };
    workspaceMock.compositeMembers = {
      g1: [
        { path: "/ws/a", kind: "local" },
        { path: "/ws/b", kind: "local" },
        { path: "/home/svc", kind: "ssh" },
      ],
    };
    invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) =>
      statusResponse(args.root, [{ path: `${args.root}/f.ts`, status: "modified" }], {
        branch: args.root.endsWith("a") ? "main" : "dev",
      }),
    );
    await useGitStore.getState().refresh();
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.GIT_STATUS, { root: "/ws/a" });
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.GIT_STATUS, { root: "/ws/b" });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.GIT_STATUS, { root: "/home/svc" });
    expect(useGitStore.getState().changedByPath).toEqual({
      "/ws/a/f.ts": "modified",
      "/ws/b/f.ts": "modified",
    });
  });

  it("does not call git_status for a standalone SSH workspace", async () => {
    workspaceMock.state = {
      active_workspace: { uuid: "ssh1", path: "/home/wna", kind: "ssh" },
      projects_home: "D:\\Projects",
    };
    useGitStore.setState({ lastRoot: "D:\\old-local" });
    await useGitStore.getState().refresh();
    await useGitStore.getState().refresh("/home/wna");
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("同一根刷新在途时不再发命令，合并成完成后间隔一次补刷，最终是最新状态", async () => {
    vi.useFakeTimers();
    workspaceMock.state = {
      active_workspace: { uuid: "p1", path: "/ws", kind: "project" },
      projects_home: null,
    };
    let releaseOld: (value: unknown) => void = () => {};
    invokeCmdMock
      .mockImplementationOnce(() => new Promise((resolve) => (releaseOld = resolve)))
      .mockResolvedValueOnce(statusResponse("/ws", [], { branch: "new" }));
    const older = useGitStore.getState().refresh("/ws");
    const merged = [useGitStore.getState().refresh("/ws"), useGitStore.getState().refresh("/WS/")];
    expect(invokeCmdMock).toHaveBeenCalledTimes(1);

    releaseOld(
      statusResponse("/ws", [{ path: "/ws/a.ts", status: "modified" }], { branch: "old" }),
    );
    await vi.advanceTimersByTimeAsync(GIT_REFRESH_MIN_INTERVAL_MS - 1);
    // 补刷要等到距上次开始满最小间隔。
    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([older, ...merged]);

    expect(invokeCmdMock).toHaveBeenCalledTimes(2);
    expect(useGitStore.getState().branch).toBe("new");
    expect(useGitStore.getState().changedByPath).toEqual({});
  });

  it("不同根不合并；在途结束后的新请求立即发命令", async () => {
    invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) =>
      statusResponse(args.root, []),
    );
    await Promise.all([useGitStore.getState().refresh("/a"), useGitStore.getState().refresh("/b")]);
    expect(invokeCmdMock).toHaveBeenCalledTimes(2);
    await useGitStore.getState().refresh("/a");
    expect(invokeCmdMock).toHaveBeenCalledTimes(3);
  });

  it("在途刷新失败也会释放，下一次请求正常发出", async () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    invokeCmdMock
      .mockRejectedValueOnce({ code: "GIT_STATUS_EXEC_FAILED", message: "boom" })
      .mockResolvedValueOnce(statusResponse("/ws", [], { branch: "after" }));
    await useGitStore.getState().refresh("/ws");
    await useGitStore.getState().refresh("/ws");
    expect(invokeCmdMock).toHaveBeenCalledTimes(2);
    expect(useGitStore.getState().branch).toBe("after");
    errorSpy.mockRestore();
  });

  it("ignores responses after a workspace switch and drops the previous workspace snapshots", async () => {
    workspaceMock.state = {
      active_workspace: { uuid: "p1", path: "/one", kind: "project" },
      projects_home: null,
    };
    invokeCmdMock.mockImplementation(async (_cmd, args: { root: string }) =>
      statusResponse(args.root, [{ path: `${args.root}/f.ts`, status: "modified" }]),
    );
    await useGitStore.getState().refresh("/one");
    let release: (value: unknown) => void = () => {};
    invokeCmdMock.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const pending = useGitStore.getState().refresh("/one");
    workspaceMock.state = {
      active_workspace: { uuid: "p2", path: "/two", kind: "project" },
      projects_home: null,
    };
    release(statusResponse("/one", [{ path: "/one/late.ts", status: "modified" }]));
    await pending;
    expect(useGitStore.getState().changedByPath).toEqual({ "/one/f.ts": "modified" });
    await useGitStore.getState().refresh("/two");
    const s = useGitStore.getState();
    expect(s.lastRoot).toBe("/two");
    expect(Object.keys(s.byMember)).toEqual(["/two"]);
    expect(s.changedByPath).toEqual({ "/two/f.ts": "modified" });
  });
});
