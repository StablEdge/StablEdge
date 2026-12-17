import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));

import { followWorktreeRoot, useThreadWorktreeStore } from "./threadWorktreeStore";

const info = {
  threadId: "t1",
  branch: "stabledge/t1-abc",
  base: "0",
  originRoot: "D:\\repo",
  projectRoot: "C:\\data\\worktrees\\abc",
};

const listed = (sessions = [info]) => ({ sessions });

beforeEach(() => {
  invokeCmd.mockReset();
  useThreadWorktreeStore.setState({
    byThread: {},
    active: null,
    finishedByThread: {},
    finishErrorByThread: {},
  });
  useThreadWorktreeStore.getState().setActiveThread(null);
});

describe("threadWorktreeStore", () => {
  it("激活对话在工作树里时，原项目根换成工作树目录，其它根不动", async () => {
    invokeCmd.mockResolvedValue(listed());
    await useThreadWorktreeStore.getState().refresh();
    expect(followWorktreeRoot("D:/repo/")).toBe("D:/repo/");

    useThreadWorktreeStore.getState().setActiveThread("t1");
    expect(followWorktreeRoot("d:/REPO/")).toBe(info.projectRoot);
    expect(followWorktreeRoot("D:\\other")).toBe("D:\\other");
    expect(followWorktreeRoot(null)).toBeNull();

    useThreadWorktreeStore.getState().setActiveThread("t2");
    expect(followWorktreeRoot("D:\\repo")).toBe("D:\\repo");
  });

  it("结束后记下结果并重拉列表；失败时记下原因", async () => {
    invokeCmd.mockResolvedValueOnce(listed());
    await useThreadWorktreeStore.getState().refresh();
    useThreadWorktreeStore.getState().setActiveThread("t1");

    const done = { branch: info.branch, base: "0", commits: 2, diffStat: "a | 1", changed: true };
    invokeCmd.mockResolvedValueOnce(done).mockResolvedValueOnce(listed([]));
    expect(await useThreadWorktreeStore.getState().finish("t1", "msg")).toEqual(done);
    expect(invokeCmd).toHaveBeenCalledWith("thread_worktree_finish", {
      threadId: "t1",
      message: "msg",
      scopeToken: "scope",
    });
    const state = useThreadWorktreeStore.getState();
    expect(state.finishedByThread.t1).toEqual(done);
    expect(state.byThread.t1).toBeUndefined();
    expect(state.active).toBeNull();

    invokeCmd.mockRejectedValueOnce({ message: "这条对话不在工作树里" });
    expect(await useThreadWorktreeStore.getState().finish("t1", "msg")).toBeNull();
    expect(useThreadWorktreeStore.getState().finishErrorByThread.t1).toBe("这条对话不在工作树里");
  });
});
