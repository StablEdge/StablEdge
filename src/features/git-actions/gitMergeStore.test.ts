import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  refreshGit: vi.fn(async () => undefined),
  openCommit: vi.fn(),
  handToAgent: vi.fn(async () => undefined),
  operation: "merging" as string,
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
    getState: () => ({
      refresh: mocks.refreshGit,
      snapshotForPath: () => ({ operation: mocks.operation }),
    }),
  },
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ createThread: vi.fn() }) },
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ state: null }) },
}));
vi.mock("../thread-worktree/threadWorktreeStore", () => ({
  useThreadWorktreeStore: { getState: () => ({ refresh: vi.fn() }) },
}));
vi.mock("./gitPublishStore", () => ({
  useGitPublishStore: { getState: () => ({ openCommit: mocks.openCommit }) },
}));
vi.mock("./gitAssist", () => ({ handToAgent: mocks.handToAgent }));

import { rootKey, useGitActionsStore } from "./gitActionsStore";
import { useGitMergeStore } from "./gitMergeStore";

const ROOT = "D:\\proj";
const REQUEST = { branch: "feature", remote: false, stashFirst: false };

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>): void {
  mocks.invokeCmd.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    const handler = handlers[cmd];
    if (!handler) throw new Error(`unexpected ${cmd}`);
    const out = handler(args);
    if (out instanceof Error) throw out;
    return out;
  });
}

function cmdError(code: string): CommandError {
  return new CommandError({ code, message: code, retryable: false });
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.openCommit.mockClear();
  mocks.handToAgent.mockClear();
  mocks.operation = "merging";
  useGitMergeStore.setState({
    panelRoot: null,
    busyByRoot: {},
    error: null,
    markersPrompt: null,
    abortConfirm: null,
    activityRetry: null,
    dirtyMerge: null,
    stashByRoot: {},
  });
  useGitActionsStore.setState({ notice: null, restorePrompt: null, busyByRoot: {} });
});

describe("gitMergeStore", () => {
  it("合并冲突：打开冲突面板", async () => {
    route({
      [CMD.GIT_MERGE]: () => ({
        outcome: "conflict",
        conflicts: ["D:\\proj\\a.ts"],
        stashed: false,
        restorableStash: null,
      }),
    });
    await useGitMergeStore.getState().merge(ROOT, REQUEST);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.GIT_MERGE, {
      root: ROOT,
      request: REQUEST,
      confirmed: false,
    });
    expect(useGitMergeStore.getState().panelRoot).toBe(ROOT);
    expect(useGitActionsStore.getState().notice?.key).toBe("gitActions.notice.mergeConflict");
  });

  it("工作区不干净：给出提交 / 暂存后合并的选择；暂存后合并带 stashFirst", async () => {
    route({ [CMD.GIT_MERGE]: () => cmdError(ERROR_CODE.GIT_OPS_DIRTY_TREE) });
    await useGitMergeStore.getState().merge(ROOT, REQUEST);
    expect(useGitMergeStore.getState().dirtyMerge).toEqual({ root: ROOT, request: REQUEST });

    route({
      [CMD.GIT_MERGE]: () => ({
        outcome: "merged",
        conflicts: [],
        stashed: true,
        restorableStash: { commit: "s1", branch: "main" },
      }),
    });
    await useGitMergeStore.getState().merge(ROOT, { ...REQUEST, stashFirst: true });
    expect(useGitMergeStore.getState().dirtyMerge).toBeNull();
    expect(useGitActionsStore.getState().restorePrompt).toEqual({
      root: ROOT,
      entry: { commit: "s1", branch: "main" },
    });
  });

  it("标记已解决：文件里还有冲突标记时先确认，确认后带 force 重发", async () => {
    route({
      [CMD.GIT_MARK_RESOLVED]: (args) =>
        args.force
          ? { resolved: ["D:\\proj\\a.ts"], withMarkers: [], remaining: [] }
          : { resolved: [], withMarkers: ["D:\\proj\\a.ts"], remaining: ["D:\\proj\\a.ts"] },
    });
    await useGitMergeStore.getState().markResolved(ROOT, ["D:\\proj\\a.ts"]);
    expect(useGitMergeStore.getState().markersPrompt).toEqual({
      root: ROOT,
      paths: ["D:\\proj\\a.ts"],
    });

    await useGitMergeStore.getState().markResolved(ROOT, ["D:\\proj\\a.ts"], true);
    expect(mocks.invokeCmd).toHaveBeenLastCalledWith(CMD.GIT_MARK_RESOLVED, {
      root: ROOT,
      paths: ["D:\\proj\\a.ts"],
      force: true,
    });
    expect(useGitMergeStore.getState().markersPrompt).toBeNull();
  });

  it("中止合并遇到运行占用：确认后带 confirmed 重发并关闭面板", async () => {
    route({
      [CMD.GIT_MERGE_ABORT]: (args) =>
        args.confirmed ? { aborted: true } : cmdError(ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE),
    });
    useGitMergeStore.getState().openPanel(ROOT);
    await useGitMergeStore.getState().abort(ROOT);
    expect(useGitMergeStore.getState().activityRetry).toEqual({ kind: "abort", root: ROOT });

    await useGitMergeStore.getState().abort(ROOT, true);
    expect(useGitMergeStore.getState().panelRoot).toBeNull();
    expect(useGitActionsStore.getState().notice?.key).toBe("gitActions.notice.mergeAborted");
  });

  it("完成合并：打开提交弹窗的完成合并模式", () => {
    useGitMergeStore.getState().openPanel(ROOT);
    useGitMergeStore.getState().finishMerge(ROOT);
    expect(mocks.openCommit).toHaveBeenCalledWith(ROOT, "merge");
    expect(useGitMergeStore.getState().panelRoot).toBeNull();
  });

  it("让 Agent 处理：恢复暂存冲突用 stash_conflict 场景", async () => {
    mocks.operation = "conflicted";
    await useGitMergeStore.getState().assist(ROOT, { kind: "new" });
    expect(mocks.handToAgent).toHaveBeenCalledWith(
      ROOT,
      { scenario: "stash_conflict", detail: null, files: [], extra: [] },
      { kind: "new" },
    );
  });

  it("恢复暂存产生冲突时记下暂存，冲突解决后可按提交号删除", async () => {
    const entry = { commit: "s9", branch: "main" };
    route({
      [CMD.GIT_STASH_RESTORE]: () => ({ restored: false, conflicts: ["D:\\proj\\a.ts"] }),
      [CMD.GIT_BRANCHES]: () => ({ current: "main", dirty: true, local: [], remote: [] }),
    });
    useGitActionsStore.setState({ restorePrompt: { root: ROOT, entry } });
    await useGitActionsStore.getState().restoreStash(ROOT, "s9");
    expect(useGitMergeStore.getState().stashByRoot[rootKey(ROOT)]).toEqual(entry);

    route({ [CMD.GIT_STASH_DROP]: () => ({}) });
    await useGitMergeStore.getState().dropStash(ROOT);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.GIT_STASH_DROP, { root: ROOT, commit: "s9" });
    expect(useGitMergeStore.getState().stashByRoot).toEqual({});
  });

  it("用户点「稍后」不记暂存", () => {
    useGitActionsStore.setState({
      restorePrompt: { root: ROOT, entry: { commit: "s", branch: "b" } },
    });
    useGitActionsStore.getState().dismissRestore();
    expect(useGitMergeStore.getState().stashByRoot).toEqual({});
  });

  it("恢复失败或被占用拦下时不记暂存；确认占用后重发产生冲突时才记", async () => {
    const entry = { commit: "s7", branch: "main" };
    route({ [CMD.GIT_STASH_RESTORE]: () => cmdError(ERROR_CODE.GIT_OPS_STASH_FAILED) });
    useGitActionsStore.setState({ restorePrompt: { root: ROOT, entry } });
    await useGitActionsStore.getState().restoreStash(ROOT, "s7");
    expect(useGitMergeStore.getState().stashByRoot).toEqual({});

    route({
      [CMD.GIT_STASH_RESTORE]: (args) =>
        args.confirmed
          ? { restored: false, conflicts: ["D:\\proj\\a.ts"] }
          : cmdError(ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE),
      [CMD.GIT_WORKSPACE_ACTIVITY]: () => ({ items: [] }),
      [CMD.GIT_BRANCHES]: () => ({ current: "main", dirty: true, local: [], remote: [] }),
    });
    useGitActionsStore.setState({ restorePrompt: { root: ROOT, entry } });
    await useGitActionsStore.getState().restoreStash(ROOT, "s7");
    expect(useGitMergeStore.getState().stashByRoot).toEqual({});

    await useGitActionsStore.getState().activityConfirm?.proceed();
    expect(useGitMergeStore.getState().stashByRoot[rootKey(ROOT)]).toEqual(entry);
  });
});
