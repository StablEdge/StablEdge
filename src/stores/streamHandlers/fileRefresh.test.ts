/**
 * fileRefresh：file_* 写盘工具驱动的工作区节流刷新。
 *
 * 锁定两块行为：
 * - `isFileMutationTool`：写盘工具命中、只读工具未命中、大小写边界；
 * - `scheduleFileMutationRefresh`：窗口外立即执行、窗口内合并为一次尾随执行。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { FILE_REFRESH_THROTTLE_MS } from "../../components/Chat/constants";

const bumpFileTree = vi.fn();
const invalidateFileTreePaths = vi.fn();
const gitRefresh = vi.fn().mockResolvedValue(undefined);
const gitRepoRootForPath = vi.fn((_path?: string): string | null => null);

vi.mock("../workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ bumpFileTree, invalidateFileTreePaths }) },
}));
vi.mock("../gitStore", () => ({
  useGitStore: {
    getState: () => ({ refresh: gitRefresh, repoRootForPath: gitRepoRootForPath }),
  },
}));
const notifyDiskChanged = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../features/editor/disk-sync/diskSync", () => ({
  notifyDiskChanged,
  DISK_SYNC_SOURCE: { TOOL_RESULT: "tool-result" },
}));

import {
  extractMutationPath,
  isFileMutationTool,
  isOfficeMutationTool,
  isTerminalMutationTool,
  isWorkspaceMutationTool,
  scheduleFileMutationRefresh,
  resetFileRefreshThrottleForTest,
} from "./fileRefresh";

describe("isFileMutationTool", () => {
  it("命中全部写盘工具", () => {
    for (const name of ["file_create", "file_modify"]) {
      expect(isFileMutationTool(name)).toBe(true);
    }
    expect(isFileMutationTool("text_file", { action: "create" })).toBe(true);
    expect(isFileMutationTool("text_file", '{"action":"modify"}')).toBe(true);
    expect(isFileMutationTool("text_file", { action: "read" })).toBe(false);
  });

  it("只读工具与无关工具未命中", () => {
    for (const name of ["file_read", "file_list", "web_search", "report_result", ""]) {
      expect(isFileMutationTool(name)).toBe(false);
    }
  });

  it("大小写边界：大写变体按小写归一后命中", () => {
    expect(isFileMutationTool("FILE_CREATE")).toBe(true);
    expect(isFileMutationTool("FILE_MODIFY")).toBe(true);
  });

  it("terminal 不算文件工具（无法定位路径，由 isTerminalMutationTool 单独判定）", () => {
    expect(isFileMutationTool("terminal", { action: "execute", command: "touch a" })).toBe(false);
  });
});

describe("isTerminalMutationTool / isWorkspaceMutationTool（0.4.0 P1-4）", () => {
  it("execute / wait / kill 视为可能改盘", () => {
    for (const action of ["execute", "wait", "kill"]) {
      expect(isTerminalMutationTool("terminal", { action })).toBe(true);
      expect(isWorkspaceMutationTool("terminal", JSON.stringify({ action }))).toBe(true);
    }
  });

  it("read / write 与缺 action、非对象入参不触发", () => {
    expect(isTerminalMutationTool("terminal", { action: "read", shell_id: "s1" })).toBe(false);
    expect(isTerminalMutationTool("terminal", { action: "write", input: "y" })).toBe(false);
    expect(isTerminalMutationTool("terminal", {})).toBe(false);
    expect(isTerminalMutationTool("terminal")).toBe(false);
    expect(isTerminalMutationTool("terminal", "not json")).toBe(false);
    expect(isTerminalMutationTool("terminal", "[]")).toBe(false);
  });

  it("只认 terminal 工具名（大小写不敏感），其它工具不受影响", () => {
    expect(isTerminalMutationTool("TERMINAL", { action: "execute" })).toBe(true);
    expect(isTerminalMutationTool("file_read", { action: "execute" })).toBe(false);
    expect(isTerminalMutationTool("skill", { action: "execute" })).toBe(false);
  });

  it("isWorkspaceMutationTool 是 file_* 与 terminal 的并集", () => {
    expect(isWorkspaceMutationTool("file_create")).toBe(true);
    expect(isWorkspaceMutationTool("text_file", { action: "modify" })).toBe(true);
    expect(isWorkspaceMutationTool("terminal", { action: "execute" })).toBe(true);
    expect(isWorkspaceMutationTool("terminal", { action: "read" })).toBe(false);
    expect(isWorkspaceMutationTool("file_read")).toBe(false);
  });
});

describe("office 工具改写判定", () => {
  it("新建 / 应用修改 / 恢复版本视为改盘，并带出目标路径", () => {
    for (const action of ["create_blank", "apply_changes", "restore_version"]) {
      const args = { action, path: "D:\\ws\\deck.pptx" };
      expect(isOfficeMutationTool("office", args)).toBe(true);
      expect(isWorkspaceMutationTool("office", JSON.stringify(args))).toBe(true);
      expect(extractMutationPath("office", args)).toBe("D:\\ws\\deck.pptx");
    }
  });

  it("只读动作与检查点不触发", () => {
    for (const action of ["read_content", "inspect_layout", "checkpoint", "list_versions"]) {
      expect(isWorkspaceMutationTool("office", { action, path: "a.pptx" })).toBe(false);
    }
  });

  it("file_* 仍按原路径解析，终端返回 null", () => {
    expect(extractMutationPath("FILE_MODIFY", { path: "a.ts" })).toBe("a.ts");
    expect(extractMutationPath("terminal", { action: "execute" })).toBeNull();
  });
});

describe("scheduleFileMutationRefresh", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-12T00:00:00Z"));
    resetFileRefreshThrottleForTest();
    bumpFileTree.mockClear();
    invalidateFileTreePaths.mockClear();
    notifyDiskChanged.mockClear();
    gitRefresh.mockClear();
    gitRepoRootForPath.mockClear();
    gitRepoRootForPath.mockReturnValue(null);
    // 上次刷新时刻初始为 0：把系统时间推进到远超一个节流窗口，保证首调用走立即分支。
    vi.advanceTimersByTime(FILE_REFRESH_THROTTLE_MS * 2);
  });

  afterEach(() => {
    resetFileRefreshThrottleForTest();
    vi.useRealTimers();
  });

  it("窗口外首次调用立即刷新（文件树 nonce 即时自增）", () => {
    scheduleFileMutationRefresh();
    expect(bumpFileTree).toHaveBeenCalledTimes(1);
  });

  it("窗口内多次调用合并为一次尾随刷新", () => {
    scheduleFileMutationRefresh();
    scheduleFileMutationRefresh();
    scheduleFileMutationRefresh();
    expect(bumpFileTree).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(FILE_REFRESH_THROTTLE_MS);
    expect(bumpFileTree).toHaveBeenCalledTimes(2);
  });

  it("同一窗口合并并去重宿主确认的 changed paths", () => {
    scheduleFileMutationRefresh("src/a.ts");
    scheduleFileMutationRefresh("src/a.ts");
    scheduleFileMutationRefresh("src/b.ts");
    vi.advanceTimersByTime(FILE_REFRESH_THROTTLE_MS);

    expect(invalidateFileTreePaths).toHaveBeenNthCalledWith(1, ["src/a.ts"]);
    expect(invalidateFileTreePaths).toHaveBeenNthCalledWith(2, ["src/a.ts", "src/b.ts"]);
    expect(bumpFileTree).not.toHaveBeenCalled();
  });

  it("同一窗口内 20 个同目录文件只形成一个路径刷新批次", () => {
    scheduleFileMutationRefresh();
    invalidateFileTreePaths.mockClear();
    bumpFileTree.mockClear();

    for (let index = 0; index < 20; index += 1) {
      scheduleFileMutationRefresh(`src/generated/${index}.ts`);
    }
    vi.advanceTimersByTime(FILE_REFRESH_THROTTLE_MS);

    expect(invalidateFileTreePaths).toHaveBeenCalledTimes(1);
    expect(invalidateFileTreePaths).toHaveBeenCalledWith(
      Array.from({ length: 20 }, (_, index) => `src/generated/${index}.ts`),
    );
    expect(bumpFileTree).not.toHaveBeenCalled();
  });

  it("跨窗口的调用各自立即刷新", () => {
    scheduleFileMutationRefresh();
    vi.advanceTimersByTime(FILE_REFRESH_THROTTLE_MS + 1);
    scheduleFileMutationRefresh();
    expect(bumpFileTree).toHaveBeenCalledTimes(2);
  });

  it("刷新经统一磁盘同步入口（路径未知 = 全量，非 dirty 守卫在 editorStore 内）", async () => {
    scheduleFileMutationRefresh();
    await vi.runAllTimersAsync();
    expect(notifyDiskChanged).toHaveBeenCalledTimes(1);
    expect(notifyDiskChanged).toHaveBeenCalledWith(null, "tool-result");
    expect(gitRefresh).toHaveBeenCalledTimes(1);
  });

  it("已知路径把改动路径交给磁盘同步（编辑器 / 本地预览 / 内嵌预览）", async () => {
    scheduleFileMutationRefresh("D:\\ws\\site\\index.html");
    await vi.runAllTimersAsync();
    expect(notifyDiskChanged).toHaveBeenCalledWith(["D:\\ws\\site\\index.html"], "tool-result");
  });

  it("已知路径只刷新所属成员仓库", async () => {
    gitRepoRootForPath.mockImplementation((path?: string) =>
      (path ?? "").startsWith("D:\\ws\\b") ? "D:\\ws\\b" : "D:\\ws\\a",
    );
    scheduleFileMutationRefresh("D:\\ws\\b\\x.ts");
    await vi.runAllTimersAsync();
    expect(gitRefresh).toHaveBeenCalledWith("D:\\ws\\b");
    expect(gitRefresh).not.toHaveBeenCalledWith();
  });
});
