import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  refreshGit: vi.fn(async () => undefined),
  refreshWorktrees: vi.fn(async () => undefined),
  createThread: vi.fn(() => "thread-new"),
  deleteThread: vi.fn(async (_id: string) => undefined),
  snapshot: null as { changes: unknown[] } | null,
}));

vi.mock("../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../stores/gitStore", () => ({
  useGitStore: {
    getState: () => ({ refresh: mocks.refreshGit, snapshotForPath: () => mocks.snapshot }),
  },
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => ({ createThread: mocks.createThread, deleteThread: mocks.deleteThread }),
  },
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({ state: { active_workspace: { uuid: "ws-1" } } }),
  },
}));
vi.mock("../thread-worktree/threadWorktreeStore", () => ({
  useThreadWorktreeStore: { getState: () => ({ refresh: mocks.refreshWorktrees }) },
}));

import { rootKey, useGitActionsStore } from "./gitActionsStore";

const ROOT = "D:\\proj";
const BRANCHES = { current: "main", dirty: false, local: [], remote: [], threadBranches: [] };

function cmdError(code: string): CommandError {
  return new CommandError({ code, message: code, retryable: false });
}

/** 按命令名分派 mock 返回；`handlers` 里返回 Error 时抛出。 */
function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>): void {
  mocks.invokeCmd.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    const handler = handlers[cmd];
    if (!handler) throw new Error(`unexpected ${cmd}`);
    const out = handler(args);
    if (out instanceof Error) throw out;
    return out;
  });
}

function callsOf(cmd: string): Record<string, unknown>[] {
  return mocks.invokeCmd.mock.calls
    .filter(([name]) => name === cmd)
    .map(([, args]) => args as Record<string, unknown>);
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.createThread.mockClear();
  mocks.deleteThread.mockClear();
  mocks.snapshot = null;
  useGitActionsStore.setState({
    busyByRoot: {},
    branchesByRoot: {},
    worktreesByRoot: {},
    notice: null,
    activityConfirm: null,
    dirtyPrompt: null,
    divergedRoot: null,
    restorePrompt: null,
  });
});

describe("rootKey", () => {
  it("normalizes separators, trailing slash and case", () => {
    expect(rootKey("D:\\Proj\\")).toBe(rootKey("d:/proj"));
  });
});

describe("switchBranch", () => {
  const request = { branch: "dev", create: false, track: null, dirtyStrategy: "carry" as const };

  it("asks for confirmation on WORKSPACE_ACTIVE and resends with confirmed=true", async () => {
    const items = [{ kind: "conversation", id: "t1", root: ROOT }];
    route({
      [CMD.GIT_SWITCH_BRANCH]: (args) =>
        args.confirmed
          ? { branch: "dev", stashed: false, restorableStash: null }
          : cmdError(ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE),
      [CMD.GIT_WORKSPACE_ACTIVITY]: () => ({ items }),
      [CMD.GIT_BRANCHES]: () => BRANCHES,
    });

    await useGitActionsStore.getState().switchBranch(ROOT, ROOT, request);
    const confirm = useGitActionsStore.getState().activityConfirm;
    expect(confirm?.action).toBe("switch");
    expect(confirm?.items).toEqual(items);
    expect(confirm?.worktree?.request.branch).toBe("dev");
    expect(callsOf(CMD.GIT_SWITCH_BRANCH)).toHaveLength(1);
    expect(useGitActionsStore.getState().busyByRoot).toEqual({});

    await confirm?.proceed();
    const sent = callsOf(CMD.GIT_SWITCH_BRANCH);
    expect(sent).toHaveLength(2);
    expect(sent[1].confirmed).toBe(true);
    expect(useGitActionsStore.getState().notice?.key).toBe("gitActions.notice.switched");
    expect(mocks.refreshGit).toHaveBeenCalledWith(ROOT);
  });

  it("maps known error codes to dedicated notices", async () => {
    route({ [CMD.GIT_SWITCH_BRANCH]: () => cmdError(ERROR_CODE.GIT_OPS_BRANCH_IN_USE) });
    await useGitActionsStore.getState().switchBranch(ROOT, ROOT, request);
    expect(useGitActionsStore.getState().notice?.key).toBe(
      `gitActions.error.${ERROR_CODE.GIT_OPS_BRANCH_IN_USE}`,
    );
  });

  it("falls back to the generic notice for unknown codes", async () => {
    route({ [CMD.GIT_SWITCH_BRANCH]: () => cmdError("SOMETHING_ELSE") });
    await useGitActionsStore.getState().switchBranch(ROOT, ROOT, request);
    expect(useGitActionsStore.getState().notice?.key).toBe("gitActions.error.generic");
  });
});

describe("requestSwitch", () => {
  it("prompts for a dirty strategy when the tree is dirty", async () => {
    useGitActionsStore.setState({
      branchesByRoot: { [rootKey(ROOT)]: { ...BRANCHES, dirty: true } },
    });
    await useGitActionsStore
      .getState()
      .requestSwitch(ROOT, ROOT, { branch: "dev", create: false, track: null });
    expect(useGitActionsStore.getState().dirtyPrompt?.target.branch).toBe("dev");
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });

  it("uses the live status snapshot rather than the cached branch list", async () => {
    useGitActionsStore.setState({
      branchesByRoot: { [rootKey(ROOT)]: { ...BRANCHES, dirty: false } },
    });
    mocks.snapshot = { changes: [{ path: `${ROOT}\\a.ts`, status: "modified" }] };
    await useGitActionsStore
      .getState()
      .requestSwitch(ROOT, ROOT, { branch: "dev", create: false, track: null });
    expect(useGitActionsStore.getState().dirtyPrompt?.target.branch).toBe("dev");
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });
});

describe("loadBranches", () => {
  it("drops a stale branch list that returns after a newer one", async () => {
    let releaseOld: (value: unknown) => void = () => {};
    mocks.invokeCmd
      .mockImplementationOnce(() => new Promise((resolve) => (releaseOld = resolve)))
      .mockResolvedValueOnce({ ...BRANCHES, current: "new" });
    const older = useGitActionsStore.getState().loadBranches(ROOT);
    await useGitActionsStore.getState().loadBranches(ROOT);
    releaseOld({ ...BRANCHES, current: "old" });
    await older;
    expect(useGitActionsStore.getState().branchesByRoot[rootKey(ROOT)]?.current).toBe("new");
  });
});

describe("pull", () => {
  it("marks the root as diverged on PULL_NOT_FF", async () => {
    route({ [CMD.GIT_PULL]: () => cmdError(ERROR_CODE.GIT_OPS_PULL_NOT_FF) });
    await useGitActionsStore.getState().pull(ROOT, "ff_only");
    expect(useGitActionsStore.getState().divergedRoot).toBe(ROOT);
  });

  it("ignores a second click while the same repo is busy", async () => {
    let release: () => void = () => undefined;
    route({
      [CMD.GIT_PULL]: () =>
        new Promise((resolve) => (release = () => resolve({ outcome: "upToDate", conflicts: [] }))),
      [CMD.GIT_BRANCHES]: () => BRANCHES,
    });
    const first = useGitActionsStore.getState().pull(ROOT, "ff_only");
    await useGitActionsStore.getState().pull(ROOT, "ff_only");
    release();
    await first;
    expect(callsOf(CMD.GIT_PULL)).toHaveLength(1);
    expect(useGitActionsStore.getState().notice?.key).toBe("gitActions.notice.upToDate");
  });
});

describe("openInWorktree", () => {
  it("opens the worktree, creates a thread and binds it", async () => {
    route({
      [CMD.GIT_WORKTREE_OPEN_BRANCH]: () => ({
        reused: false,
        worktree: { id: "wt-1", branch: "dev", dir: "D:\\wt" },
      }),
      [CMD.GIT_WORKTREE_BIND_THREAD]: () => ({}),
      [CMD.GIT_WORKTREE_LIST]: () => ({ worktrees: [] }),
    });
    await useGitActionsStore
      .getState()
      .openInWorktree(ROOT, { branch: "dev", create: false, track: null });
    expect(mocks.createThread).toHaveBeenCalledWith("ws-1");
    expect(callsOf(CMD.GIT_WORKTREE_BIND_THREAD)[0]).toMatchObject({
      root: ROOT,
      id: "wt-1",
      threadId: "thread-new",
      confirmed: true,
    });
    expect(useGitActionsStore.getState().notice?.key).toBe("gitActions.notice.worktreeOpened");
    expect(mocks.deleteThread).not.toHaveBeenCalled();
  });

  it("discards the new empty thread when binding fails", async () => {
    route({
      [CMD.GIT_WORKTREE_OPEN_BRANCH]: () => ({
        reused: false,
        worktree: { id: "wt-1", branch: "dev", dir: "D:\\wt" },
      }),
      [CMD.GIT_WORKTREE_BIND_THREAD]: () => cmdError("GIT_WORKTREE_BIND_FAILED"),
    });
    await useGitActionsStore
      .getState()
      .openInWorktree(ROOT, { branch: "dev", create: false, track: null });
    expect(mocks.createThread).toHaveBeenCalledWith("ws-1");
    expect(mocks.deleteThread).toHaveBeenCalledWith("thread-new");
    expect(useGitActionsStore.getState().notice?.tone).toBe("error");
  });

  it("creates no thread when the worktree cannot be opened", async () => {
    route({
      [CMD.GIT_WORKTREE_OPEN_BRANCH]: () => cmdError("GIT_WORKTREE_OPEN_FAILED"),
    });
    await useGitActionsStore
      .getState()
      .openInWorktree(ROOT, { branch: "dev", create: false, track: null });
    expect(mocks.createThread).not.toHaveBeenCalled();
    expect(mocks.deleteThread).not.toHaveBeenCalled();
  });

  it("keeps the bound thread when a later refresh fails", async () => {
    route({
      [CMD.GIT_WORKTREE_OPEN_BRANCH]: () => ({
        reused: true,
        worktree: { id: "wt-1", branch: "dev", dir: "D:\\wt" },
      }),
      [CMD.GIT_WORKTREE_BIND_THREAD]: () => ({}),
    });
    mocks.refreshWorktrees.mockRejectedValueOnce(new Error("refresh failed"));
    await useGitActionsStore
      .getState()
      .openInWorktree(ROOT, { branch: "dev", create: false, track: null });
    expect(mocks.deleteThread).not.toHaveBeenCalled();
  });
});
