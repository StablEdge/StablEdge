/**
 * 磁盘同步按路径定向核对（0.4.5 止血 b）：给了路径只 stat 命中的标签，路径未知仍全量；
 * 回归：外部程序改了已打开的文件，监听批次带着它的路径到达时照样发现并重读。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: mocks.invokeCmd,
  CommandError: { is: () => false },
}));
vi.mock("../../../stores/localPreviewReload", () => ({
  reloadChangedLocalPreviews: vi.fn(async () => 0),
}));
vi.mock("./inlinePreviewRegistry", () => ({
  refreshInlinePreviews: vi.fn(async () => 0),
}));

import { useEditorStore } from "../../../stores/editorStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { __resetSessionStateForTests } from "../../../stores/editorPersistence";
import { resetLoadRecheckForTest } from "../../../stores/editorLoadRecheck";
import { diskPathMatcher } from "./diskPathKey";
import { DISK_SYNC_SOURCE, notifyDiskChanged, resetDiskSyncForTest } from "./diskSync";

const TOP = "D:\\ws\\a.ts";
const NESTED_B = "D:\\ws\\src\\b.ts";
const NESTED_C = "D:\\ws\\src\\c.ts";
const OPEN_FILES = [TOP, NESTED_B, NESTED_C];

/** 可变的磁盘桩：路径 → 正文与修改时间。 */
const disk = new Map<string, { text: string; modifiedMs: number }>();

function stubDisk(): void {
  mocks.invokeCmd.mockImplementation(async (cmd: string, args?: { path?: string }) => {
    const file = disk.get(args?.path ?? "");
    if (cmd === CMD.FS_STAT && file) {
      return { size: file.text.length, is_file: true, modified_ms: file.modifiedMs };
    }
    if (cmd === CMD.FS_READ_TEXT) return file?.text ?? "";
    return undefined;
  });
}

function statPaths(): string[] {
  return mocks.invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.FS_STAT)
    .map(([, args]) => String((args as { path?: string } | undefined)?.path));
}

function contentOf(path: string): string | undefined {
  const tab = useEditorStore.getState().tabs.find((t) => t.kind === "file" && t.path === path);
  return tab?.kind === "file" ? tab.content : undefined;
}

beforeEach(async () => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  resetLoadRecheckForTest();
  resetDiskSyncForTest();
  disk.clear();
  for (const path of OPEN_FILES) disk.set(path, { text: `v1 ${path}`, modifiedMs: 1 });
  stubDisk();
  useEditorStore.setState({
    tabs: [],
    documentContentByPath: {},
    activeKey: null,
    errorsByPath: {},
    warningsByPath: {},
    revealRequest: null,
  });
  useWorkspaceStore.setState({ state: null });
  for (const path of OPEN_FILES) await useEditorStore.getState().openFile(path);
  mocks.invokeCmd.mockClear();
});

describe("diskPathMatcher", () => {
  it("null = 全量；按归一化键比较；上级目录命中连带下面的文件；空列表谁也不命中", () => {
    expect(diskPathMatcher(null)).toBeNull();
    expect(diskPathMatcher(undefined)).toBeNull();
    const self = diskPathMatcher(["d:/WS/A.ts"]);
    expect(self?.(TOP)).toBe(true);
    expect(self?.(NESTED_B)).toBe(false);
    const dir = diskPathMatcher(["D:\\ws\\src\\"]);
    expect(dir?.(NESTED_B)).toBe(true);
    expect(dir?.(NESTED_C)).toBe(true);
    expect(dir?.(TOP)).toBe(false);
    expect(diskPathMatcher([])?.(TOP)).toBe(false);
  });
});

describe("notifyDiskChanged 定向核对编辑器标签", () => {
  it("路径已知：只 stat 命中的标签", async () => {
    await notifyDiskChanged([NESTED_B], DISK_SYNC_SOURCE.FS_WATCH);
    expect(statPaths()).toEqual([NESTED_B]);
  });

  it("路径未知：所有标签都按 stat 核对", async () => {
    await notifyDiskChanged(null, DISK_SYNC_SOURCE.FOCUS);
    expect(statPaths().sort()).toEqual([...OPEN_FILES].sort());
  });

  it("目录路径：连带核对目录下的标签", async () => {
    await notifyDiskChanged(["D:/ws/src/"], DISK_SYNC_SOURCE.TOOL_RESULT);
    expect(statPaths().sort()).toEqual([NESTED_B, NESTED_C]);
  });

  it("路径都不在打开的标签里：一个也不 stat", async () => {
    await notifyDiskChanged(["D:\\ws\\other.ts"], DISK_SYNC_SOURCE.FS_WATCH);
    expect(statPaths()).toEqual([]);
  });
});

describe("回归：外部改了已打开的文件，照样发现并重读", () => {
  it("监听批次带着该文件路径到达：重读成新内容，其它标签不动", async () => {
    disk.set(NESTED_B, { text: "v2 changed outside", modifiedMs: 2 });
    await notifyDiskChanged([NESTED_B], DISK_SYNC_SOURCE.FS_WATCH);
    expect(contentOf(NESTED_B)).toBe("v2 changed outside");
    expect(contentOf(TOP)).toBe(`v1 ${TOP}`);
  });

  it("路径未知的全量核对（聚焦 / 一轮结束）同样能发现", async () => {
    disk.set(TOP, { text: "v3 changed outside", modifiedMs: 3 });
    await notifyDiskChanged(null, DISK_SYNC_SOURCE.FOCUS);
    expect(contentOf(TOP)).toBe("v3 changed outside");
  });
});
