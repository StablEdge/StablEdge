import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../stores/gitStore", () => ({
  useGitStore: { getState: () => ({ refresh: vi.fn(), snapshotForPath: () => null }) },
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ createThread: vi.fn(), deleteThread: vi.fn() }) },
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ state: null }) },
}));
vi.mock("../thread-worktree/threadWorktreeStore", () => ({
  useThreadWorktreeStore: { getState: () => ({ refresh: vi.fn() }) },
}));

import type { GitActionsState } from "./gitActionsState";
import {
  rootKey,
  useGitActionsStore,
  type GitActionsState as StoreGitActionsState,
} from "./gitActionsStore";
import type { WorktreeActionsContext } from "./gitWorktreeActions";

const ROOT = "D:\\proj";
const WORKTREES = [{ id: "wt-1", path: "D:\\proj-wt", branch: "feat" }];

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  useGitActionsStore.setState({ worktreesByRoot: {} });
});

describe("GitActionsState 下沉为叶子模块", () => {
  it("store 与工作树动作用的是同一个状态类型", () => {
    expectTypeOf<StoreGitActionsState>().toEqualTypeOf<GitActionsState>();
    expectTypeOf<ReturnType<WorktreeActionsContext["get"]>>().toEqualTypeOf<GitActionsState>();
  });

  it("工作树动作仍挂在 store 上，并写回同一份状态", async () => {
    mocks.invokeCmd.mockResolvedValue({ worktrees: WORKTREES });
    await useGitActionsStore.getState().loadWorktrees(ROOT);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.GIT_WORKTREE_LIST, { root: ROOT });
    expect(useGitActionsStore.getState().worktreesByRoot[rootKey(ROOT)]).toEqual(WORKTREES);
  });
});
