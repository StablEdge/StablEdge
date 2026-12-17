import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
const gitState = vi.hoisted(() => ({ changedByPath: {} as Record<string, string> }));
vi.mock("../../../stores/gitStore", () => ({
  useGitStore: { getState: () => gitState },
  isNewFileChangeKind: (kind: string | undefined) => kind === "untracked" || kind === "added",
}));

import { DIFF_BASE } from "./constants";
import { loadDiffBaseline, resolveDiffBase } from "./diffBase";

const PATH = "D:/ws/a.ts";

beforeEach(() => {
  invokeCmd.mockReset();
  gitState.changedByPath = {};
});

describe("resolveDiffBase", () => {
  it("有本对话改动、没选过时默认对比改动前", () => {
    expect(resolveDiffBase(null, true)).toBe(DIFF_BASE.THREAD);
  });

  it("有改动时尊重用户选择的 HEAD", () => {
    expect(resolveDiffBase(DIFF_BASE.HEAD, true)).toBe(DIFF_BASE.HEAD);
  });

  it("没有改动记录时一律退回 HEAD", () => {
    expect(resolveDiffBase(null, false)).toBe(DIFF_BASE.HEAD);
    expect(resolveDiffBase(DIFF_BASE.THREAD, false)).toBe(DIFF_BASE.HEAD);
  });
});

describe("loadDiffBaseline", () => {
  it("本对话基准：取改动前内容，可按 hunk 操作", async () => {
    invokeCmd.mockResolvedValueOnce({ original: "old\n", modified: "new\n" });
    const got = await loadDiffBaseline({
      base: DIFF_BASE.THREAD,
      threadId: "t1",
      changePath: PATH,
      path: PATH,
    });
    expect(got).toEqual({ original: "old\n", actionable: true });
    expect(invokeCmd).toHaveBeenCalledWith("edit_change_diff", { threadId: "t1", path: PATH });
  });

  it("Git HEAD 基准：取 HEAD 内容，只读对照", async () => {
    invokeCmd.mockResolvedValueOnce({ found: true, content: "head\n" });
    const got = await loadDiffBaseline({
      base: DIFF_BASE.HEAD,
      threadId: "t1",
      changePath: PATH,
      path: PATH,
    });
    expect(got).toEqual({ original: "head\n", actionable: false });
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(invokeCmd).toHaveBeenCalledWith("git_file_baseline", { path: PATH });
  });

  it("本对话基准已失效（无 diff）时退回 HEAD", async () => {
    invokeCmd.mockResolvedValueOnce(null).mockResolvedValueOnce({ found: true, content: "head\n" });
    const got = await loadDiffBaseline({
      base: DIFF_BASE.THREAD,
      threadId: "t1",
      changePath: PATH,
      path: PATH,
    });
    expect(got).toEqual({ original: "head\n", actionable: false });
  });

  it("HEAD 里没有的新文件以空基准对照", async () => {
    gitState.changedByPath = { [PATH]: "untracked" };
    invokeCmd.mockResolvedValueOnce({ found: false, content: "" });
    const got = await loadDiffBaseline({
      base: DIFF_BASE.HEAD,
      threadId: null,
      changePath: null,
      path: PATH,
    });
    expect(got).toEqual({ original: "", actionable: false });
  });

  it("非仓库且不是新文件：没有可对比的版本", async () => {
    invokeCmd.mockResolvedValueOnce({ found: false, content: "" });
    const got = await loadDiffBaseline({
      base: DIFF_BASE.HEAD,
      threadId: null,
      changePath: null,
      path: PATH,
    });
    expect(got).toBeNull();
  });
});
