import { beforeEach, describe, expect, it, vi } from "vitest";

import { CMD } from "../platform/commands";
import { MAX_DATA_URL_BYTES } from "../components/editor/constants";
import type { EditorTab, FileEditorTab } from "./editorTabs";
import {
  createBinaryReload,
  statsWhileDirty,
  type BinaryReloadSet,
} from "./editorFileReloadBinary";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
// 只把 .xlsx 当作 Canvas 按路径打开（模拟开发开关开着）
vi.mock("../features/office-xlsx/xlsxPathBacked", () => ({
  isXlsxPathBacked: (path: string) => path.toLowerCase().endsWith(".xlsx"),
}));

type Slice = { tabs: EditorTab[]; documentContentByPath: Record<string, string> };

function fileTab(path: string, extra: Partial<FileEditorTab> = {}): FileEditorTab {
  return {
    kind: "file",
    path,
    byteSize: 10,
    modifiedMs: 1,
    dataUrl: null,
    dirty: false,
    oversized: false,
    ...extra,
  } as unknown as FileEditorTab;
}

function store(tab: FileEditorTab) {
  let state: Slice = { tabs: [tab], documentContentByPath: {} };
  const set: BinaryReloadSet = (updater) => {
    state = { ...state, ...updater(state) };
  };
  const current = () => state.tabs[0] as FileEditorTab;
  return { set, current };
}

function stat(size: number, modified: number) {
  invokeCmdMock.mockImplementation((cmd: string) => {
    if (cmd === CMD.FS_STAT) return Promise.resolve({ size, is_file: true, modified_ms: modified });
    if (cmd === CMD.FS_READ_AS_DATA_URL) return Promise.resolve("data:new");
    return Promise.resolve(undefined);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("editorFileReloadBinary：Canvas 按路径的 xlsx", () => {
  it("磁盘变了只更新大小和修改时间，不读 data URL，也不动未保存标记", async () => {
    const tab = fileTab("D:\\ws\\表.xlsx", { dirty: true });
    const { set, current } = store(tab);
    stat(20, 2);
    const changed = await createBinaryReload(set).reloadBinary(tab, "office", true);
    expect(changed).toBe(true);
    expect(current()).toMatchObject({ byteSize: 20, modifiedMs: 2, dirty: true, dataUrl: null });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_AS_DATA_URL, expect.anything());
  });

  it("没变返回 false；超过 data URL 上限也不标超大", async () => {
    const tab = fileTab("D:\\ws\\big.xlsx");
    const { set, current } = store(tab);
    stat(10, 1);
    expect(await createBinaryReload(set).reloadBinary(tab, "office", false)).toBe(false);
    stat(MAX_DATA_URL_BYTES + 1, 3);
    expect(await createBinaryReload(set).reloadBinary(tab, "office", false)).toBe(true);
    expect(current().oversized).toBe(false);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_AS_DATA_URL, expect.anything());
  });

  it("有未保存改动时只有按路径的 xlsx 还参加自动核对（Canvas 靠它发现外部改动）", () => {
    expect(statsWhileDirty(fileTab("D:\\ws\\表.xlsx", { dirty: true }))).toBe(true);
    expect(statsWhileDirty(fileTab("D:\\ws\\deck.pptx", { dirty: true }))).toBe(false);
  });

  it("其他二进制标签照旧整份重读成 data URL", async () => {
    const tab = fileTab("D:\\ws\\deck.pptx", { dataUrl: "data:old" });
    const { set, current } = store(tab);
    stat(10, 2);
    expect(await createBinaryReload(set).reloadBinary(tab, "office", false)).toBe(true);
    expect(current().dataUrl).toBe("data:new");
  });
});
