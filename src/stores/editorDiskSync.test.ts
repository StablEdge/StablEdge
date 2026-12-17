/**
 * 编辑器标签与磁盘的一致性（根因 A / B / D / F）：
 * - A：只差换行不算未保存；
 * - B：已打开的标签再次打开时按 stat 核对，变了才重读，dirty 不覆盖；
 * - D：加载中收到写盘通知，读完后补核对一次；
 * - F：保存成功后通知磁盘同步。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { useEditorStore } from "./editorStore";
import { useWorkspaceStore } from "./workspaceStore";
import { __resetSessionStateForTests } from "./editorPersistence";
import { resetLoadRecheckForTest } from "./editorLoadRecheck";
import { normalizeEol, sameTextIgnoringEol } from "./editorTextEol";
import { isDirtyContent } from "./editorFileSync";
import { setDiskSyncHandler } from "../features/editor/disk-sync/diskSyncBus";
import type { FileEditorTab } from "./editorTabs";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

const PATH = "/ws/page.html";

/** 可变的磁盘桩：stat 给 size / modified_ms，读文本给 text。 */
const disk = { text: "", size: 0, modifiedMs: 1 as number | null };
let readGate: Promise<void> | null = null;

function stubDisk(): void {
  invokeCmdMock.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_STAT) {
      return { size: disk.size, is_file: true, modified_ms: disk.modifiedMs };
    }
    if (cmd === CMD.FS_READ_TEXT) {
      const text = disk.text;
      if (readGate) await readGate;
      return text;
    }
    return undefined;
  });
}

function writeDisk(text: string, modifiedMs: number | null): void {
  disk.text = text;
  disk.size = text.length;
  disk.modifiedMs = modifiedMs;
}

function tab(): FileEditorTab {
  const t = useEditorStore.getState().tabs.find((x) => x.kind === "file" && x.path === PATH);
  if (!t || t.kind !== "file") throw new Error("tab not found");
  return t;
}

function readCount(): number {
  return invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.FS_READ_TEXT).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  resetLoadRecheckForTest();
  setDiskSyncHandler(null);
  readGate = null;
  writeDisk("<p>v1</p>", 1);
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
});

describe("A：换行无关的未保存判定", () => {
  it("normalizeEol / sameTextIgnoringEol / isDirtyContent", () => {
    expect(normalizeEol("a\r\nb\rc\n")).toBe("a\nb\nc\n");
    expect(sameTextIgnoringEol("a\r\nb\nc", "a\nb\r\nc")).toBe(true);
    expect(isDirtyContent("a\nb", "a\r\nb")).toBe(false);
    expect(isDirtyContent("a\nbx", "a\r\nb")).toBe(true);
  });

  it("混合换行的文件被 Monaco 统一换行后回写，标签不标 dirty", async () => {
    writeDisk("line1\r\nline2\nline3", 1);
    await useEditorStore.getState().openFile(PATH);
    useEditorStore.getState().setContent(PATH, "line1\nline2\nline3");
    expect(tab().dirty).toBe(false);
    useEditorStore.getState().setContent(PATH, "line1\nline2\nline3!");
    expect(tab().dirty).toBe(true);
  });
});

describe("B：再次打开已打开的标签按 stat 核对", () => {
  it("修改时间变了就重读成新内容", async () => {
    await useEditorStore.getState().openFile(PATH);
    expect(tab().content).toBe("<p>v1</p>");
    writeDisk("<p>v2</p>", 2);
    await useEditorStore.getState().openFile(PATH);
    expect(tab().content).toBe("<p>v2</p>");
    expect(tab().modifiedMs).toBe(2);
    expect(tab().dirty).toBe(false);
  });

  it("大小相同但修改时间变了也重读", async () => {
    await useEditorStore.getState().openFile(PATH);
    writeDisk("<p>v9</p>", 5);
    await useEditorStore.getState().openFile(PATH);
    expect(tab().content).toBe("<p>v9</p>");
  });

  it("没变就不重读", async () => {
    await useEditorStore.getState().openFile(PATH);
    const before = readCount();
    await useEditorStore.getState().openFile(PATH);
    expect(readCount()).toBe(before);
  });

  it("dirty 标签不被磁盘内容覆盖", async () => {
    await useEditorStore.getState().openFile(PATH);
    useEditorStore.getState().setContent(PATH, "<p>mine</p>");
    writeDisk("<p>agent</p>", 3);
    await useEditorStore.getState().openFile(PATH);
    expect(tab().dirty).toBe(true);
    expect(useEditorStore.getState().documentContentByPath[PATH]).toBe("<p>mine</p>");
  });

  it("syncFromDisk 返回是否重读；reloadOpenFromDisk 返回重读的标签数", async () => {
    await useEditorStore.getState().openFile(PATH);
    expect(await useEditorStore.getState().syncFromDisk(PATH)).toBe(false);
    writeDisk("<p>v2</p>", 2);
    expect(await useEditorStore.getState().reloadOpenFromDisk()).toBe(1);
    expect(await useEditorStore.getState().reloadOpenFromDisk()).toBe(0);
  });

  it("平台不给修改时间时退回只比大小", async () => {
    writeDisk("<p>v1</p>", null);
    await useEditorStore.getState().openFile(PATH);
    const before = readCount();
    await useEditorStore.getState().syncFromDisk(PATH);
    expect(readCount()).toBe(before);
    writeDisk("<p>longer</p>", null);
    expect(await useEditorStore.getState().syncFromDisk(PATH)).toBe(true);
    expect(tab().content).toBe("<p>longer</p>");
  });
});

describe("D：加载中收到写盘通知，读完补核对一次", () => {
  it("首次读到半截内容，读完后 stat 发现变了就重读", async () => {
    writeDisk("<p>ha", 1);
    let release: () => void = () => undefined;
    readGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const opening = useEditorStore.getState().openFile(PATH);
    await vi.waitFor(() => expect(readCount()).toBe(1));
    expect(tab().loading).toBe(true);
    // Agent 写完整个文件，写盘通知到达时标签还在加载。
    writeDisk("<p>half and the rest</p>", 2);
    expect(await useEditorStore.getState().reloadOpenFromDisk()).toBe(0);
    readGate = null;
    release();
    await opening;
    expect(tab().content).toBe("<p>half and the rest</p>");
    expect(readCount()).toBe(2);
  });

  it("加载期间没有通知就不补核对", async () => {
    await useEditorStore.getState().openFile(PATH);
    expect(readCount()).toBe(1);
    expect(invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.FS_STAT)).toHaveLength(1);
  });
});

describe("F：保存后通知磁盘同步", () => {
  it("保存成功用 [path] 与 save 来源请求同步", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    setDiskSyncHandler(handler);
    await useEditorStore.getState().openFile(PATH);
    useEditorStore.getState().setContent(PATH, "<p>edited</p>");
    await useEditorStore.getState().save(PATH);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, {
      path: PATH,
      content: "<p>edited</p>",
    });
    expect(handler).toHaveBeenCalledWith([PATH], "save");
  });

  it("保存失败不通知", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    setDiskSyncHandler(handler);
    await useEditorStore.getState().openFile(PATH);
    useEditorStore.getState().setContent(PATH, "<p>edited</p>");
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_WRITE_TEXT) throw new Error("disk full");
      return undefined;
    });
    await useEditorStore.getState().save(PATH);
    expect(handler).not.toHaveBeenCalled();
  });
});
