import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import {
  HOME_TAB_ID,
  PREF_KEY_EDITOR_WARNINGS,
  PREF_KEY_EDITOR_SESSION,
  MAX_DATA_URL_BYTES,
  MAX_OPENABLE_TEXT_BYTES,
} from "../components/editor/constants";
import { useEditorStore } from "./editorStore";
import { useWorkspaceStore } from "./workspaceStore";
import { __resetSessionStateForTests } from "./editorPersistence";
import type { FileEditorTab } from "./editorTabs";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  // editorStore 仅用 CommandError.is 做错误归类；测试默认走非 CommandError 分支。
  CommandError: { is: () => false },
}));

/** 取第 i 个标签并断言为文件标签（本测试套件只开文件标签）。 */
function fileTab(i = 0): FileEditorTab {
  const t = useEditorStore.getState().tabs[i];
  if (!t || t.kind !== "file") throw new Error(`tab[${i}] is not a file tab`);
  return t;
}

/** 按路径找到文件标签。 */
function findFile(path: string): FileEditorTab {
  const t = useEditorStore.getState().tabs.find((x) => x.kind === "file" && x.path === path);
  if (!t || t.kind !== "file") throw new Error(`file tab not found: ${path}`);
  return t;
}

/** 当前所有标签的路径（文件用 path，浏览器用 id 作占位）。 */
function tabPaths(): string[] {
  return useEditorStore.getState().tabs.map((t) => (t.kind === "file" ? t.path : t.id));
}

/** 按命令返回桩数据：FS_STAT 给 size，FS_READ_TEXT / FS_READ_AS_DATA_URL 给内容。 */
function stubFs(opts: { size?: number; text?: string; dataUrl?: string } = {}) {
  invokeCmdMock.mockImplementation((cmd: string) => {
    if (cmd === CMD.FS_STAT) return Promise.resolve({ size: opts.size ?? 0, is_file: true });
    if (cmd === CMD.FS_READ_TEXT) return Promise.resolve(opts.text ?? "");
    if (cmd === CMD.FS_READ_AS_DATA_URL) return Promise.resolve(opts.dataUrl ?? "");
    if (cmd === CMD.FS_WRITE_TEXT) return Promise.resolve(undefined);
    return Promise.resolve(undefined);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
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

describe("editorStore open / edit / save", () => {
  it("opens a text file: reads content, marks not dirty, sets active", async () => {
    stubFs({ size: 10, text: "hello" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    const tab = fileTab();
    expect(useEditorStore.getState().activeKey).toBe("/ws/a.ts");
    expect(tab.fileKind).toBe("text");
    expect(tab.content).toBe("hello");
    expect(tab.dirty).toBe(false);
    expect(tab.readOnly).toBe(false);
  });

  it("resolves relative search paths against the active workspace before FS access", async () => {
    useWorkspaceStore.setState({
      state: {
        active_workspace: { path: "D:\\work\\project" },
        projects_home: "D:\\work",
      },
    } as never);
    stubFs({ size: 10, text: "hello" });

    await useEditorStore.getState().openFile("src/report.md");

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_STAT, {
      path: "D:\\work\\project\\src\\report.md",
    });
    expect(fileTab().path).toBe("D:\\work\\project\\src\\report.md");
  });

  it("does not re-read an unchanged open file: one stat, then just re-activates", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    await useEditorStore.getState().openFile("/ws/b.ts");
    invokeCmdMock.mockClear();
    await useEditorStore.getState().openFile("/ws/a.ts");
    expect(useEditorStore.getState().activeKey).toBe("/ws/a.ts");
    expect(invokeCmdMock.mock.calls).toEqual([[CMD.FS_STAT, { path: "/ws/a.ts" }]]);
    expect(useEditorStore.getState().tabs).toHaveLength(2);
  });

  it("setContent flips dirty, revert restores original", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    useEditorStore.getState().setContent("/ws/a.ts", "abcd");
    expect(fileTab().dirty).toBe(true);
    useEditorStore.getState().revert("/ws/a.ts");
    expect(fileTab().content).toBe("abc");
    expect(fileTab().dirty).toBe(false);
  });

  it("subsequent typing updates only document content after dirty metadata is stable", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    useEditorStore.getState().setContent("/ws/a.ts", "abcd");
    const dirtyTabs = useEditorStore.getState().tabs;
    useEditorStore.getState().setContent("/ws/a.ts", "abcde");

    expect(useEditorStore.getState().tabs).toBe(dirtyTabs);
    expect(useEditorStore.getState().documentContentByPath["/ws/a.ts"]).toBe("abcde");
  });

  it("reloadFromDisk re-reads content and resets original/dirty (cancel→restore 同步视图)", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    // 模拟 agent 改盘后还原：磁盘内容回到改前态，编辑器重载覆盖内存。
    useEditorStore.getState().setContent("/ws/a.ts", "agent edited");
    expect(fileTab().dirty).toBe(true);
    stubFs({ size: 8, text: "restored" });
    await useEditorStore.getState().reloadFromDisk("/ws/a.ts");
    const tab = fileTab();
    expect(tab.content).toBe("restored");
    expect(tab.original).toBe("restored");
    expect(tab.dirty).toBe(false);
  });

  it("reloadOpenFromDisk reloads clean tabs but skips dirty ones (agent 就地改写后同步视图)", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/clean.ts");
    await useEditorStore.getState().openFile("/ws/dirty.ts");
    useEditorStore.getState().setContent("/ws/dirty.ts", "user editing");
    stubFs({ size: 9, text: "from disk" });
    await useEditorStore.getState().reloadOpenFromDisk();
    const clean = findFile("/ws/clean.ts");
    const dirty = findFile("/ws/dirty.ts");
    expect(clean.content).toBe("from disk");
    expect(clean.original).toBe("from disk");
    expect(useEditorStore.getState().documentContentByPath[dirty.path]).toBe("user editing");
    expect(dirty.dirty).toBe(true);
  });

  it("reloadOpenFromDisk does not read a stale NumPy tab as text", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/legacy.ts");
    useEditorStore.setState((s) => ({
      tabs: s.tabs.map((tab) =>
        tab.kind === "file"
          ? {
              ...tab,
              id: "/ws/group_src_S.npy",
              path: "/ws/group_src_S.npy",
              name: "group_src_S.npy",
              // 模拟升级前已经恢复进内存的旧分类。
              fileKind: "text",
            }
          : tab,
      ),
    }));
    invokeCmdMock.mockClear();

    await useEditorStore.getState().reloadOpenFromDisk();

    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, {
      path: "/ws/group_src_S.npy",
    });
    expect(findFile("/ws/group_src_S.npy").fileKind).toBe("unsupported");
  });

  it("reloadOpenFromDisk closes tabs whose files no longer exist", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/gone.md");
    await useEditorStore.getState().openFile("/ws/keep.md");
    invokeCmdMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === CMD.FS_STAT && args?.path === "/ws/gone.md") {
        return Promise.reject(new Error("fs_stat: 系统找不到指定的文件。 (os error 2)"));
      }
      if (cmd === CMD.FS_STAT) return Promise.resolve({ size: 9, is_file: true });
      if (cmd === CMD.FS_READ_TEXT) return Promise.resolve("from disk");
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().reloadOpenFromDisk();
    expect(
      useEditorStore.getState().tabs.some((t) => t.kind === "file" && t.path === "/ws/gone.md"),
    ).toBe(false);
    expect(findFile("/ws/keep.md").content).toBe("from disk");
  });

  it("reloadOpenFromDisk re-reads image / pptx / pdf tabs whose file changed on disk", async () => {
    let modified = 1_000;
    let data = "data:old";
    invokeCmdMock.mockImplementation((cmd: string) => {
      if (cmd === CMD.FS_STAT) {
        return Promise.resolve({ size: 10, is_file: true, modified_ms: modified });
      }
      if (cmd === CMD.FS_READ_AS_DATA_URL) return Promise.resolve(data);
      return Promise.resolve(undefined);
    });
    for (const path of ["/ws/a.png", "/ws/deck.pptx", "/ws/doc.pdf"]) {
      await useEditorStore.getState().openFile(path);
    }
    // 同名改写：大小不变、修改时间变化。
    modified = 2_000;
    data = "data:new";
    await useEditorStore.getState().reloadOpenFromDisk();
    for (const path of ["/ws/a.png", "/ws/deck.pptx", "/ws/doc.pdf"]) {
      expect(findFile(path).dataUrl).toBe("data:new");
      expect(findFile(path).modifiedMs).toBe(2_000);
    }
  });

  it("reloadOpenFromDisk skips unchanged binary tabs and dirty office tabs", async () => {
    invokeCmdMock.mockImplementation((cmd: string) => {
      if (cmd === CMD.FS_STAT) return Promise.resolve({ size: 10, is_file: true, modified_ms: 5 });
      if (cmd === CMD.FS_READ_AS_DATA_URL) return Promise.resolve("data:v1");
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().openFile("/ws/a.png");
    await useEditorStore.getState().openFile("/ws/deck.pptx");
    useEditorStore.setState((s) => ({
      tabs: s.tabs.map((t) =>
        t.kind === "file" && t.path === "/ws/deck.pptx" ? { ...t, dirty: true } : t,
      ),
    }));
    invokeCmdMock.mockClear();

    await useEditorStore.getState().reloadOpenFromDisk();

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_STAT, { path: "/ws/a.png" });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_STAT, { path: "/ws/deck.pptx" });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_AS_DATA_URL, expect.anything());
  });

  it("reloadFromDisk closes a tab when the file is gone", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/gone.md");
    invokeCmdMock.mockImplementation((cmd: string) => {
      if (cmd === CMD.FS_STAT) {
        return Promise.reject(new Error("No such file or directory (os error 2)"));
      }
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().reloadFromDisk("/ws/gone.md");
    expect(
      useEditorStore.getState().tabs.some((t) => t.kind === "file" && t.path === "/ws/gone.md"),
    ).toBe(false);
  });

  it("oversized text file is not read: placeholder tab, read-only", async () => {
    stubFs({ size: MAX_OPENABLE_TEXT_BYTES + 1, text: "never" });
    await useEditorStore.getState().openFile("/ws/huge.log");
    const tab = fileTab();
    expect(tab.oversized).toBe(true);
    expect(tab.readOnly).toBe(true);
    expect(tab.loading).toBe(false);
    expect(tab.content).toBe("");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, expect.anything());
  });

  it("oversized binary file is not read as data URL", async () => {
    stubFs({ size: MAX_DATA_URL_BYTES + 1, dataUrl: "data:never" });
    await useEditorStore.getState().openFile("/ws/huge.pdf");
    expect(fileTab().oversized).toBe(true);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_AS_DATA_URL, expect.anything());
  });

  it("reload marks a tab oversized when the file grew past the limit, and recovers", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/grow.log");
    stubFs({ size: MAX_OPENABLE_TEXT_BYTES + 1, text: "never" });
    invokeCmdMock.mockClear();
    await useEditorStore.getState().reloadOpenFromDisk();
    expect(findFile("/ws/grow.log").oversized).toBe(true);
    expect(findFile("/ws/grow.log").content).toBe("");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, expect.anything());

    stubFs({ size: 5, text: "small" });
    await useEditorStore.getState().reloadOpenFromDisk();
    expect(findFile("/ws/grow.log").oversized).toBe(false);
    expect(findFile("/ws/grow.log").content).toBe("small");
  });

  it("save writes via FS_WRITE_TEXT and clears dirty", async () => {
    stubFs({ size: 3, text: "abc" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    useEditorStore.getState().setContent("/ws/a.ts", "abcd");
    await useEditorStore.getState().save("/ws/a.ts");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, {
      path: "/ws/a.ts",
      content: "abcd",
    });
    const tab = fileTab();
    expect(tab.dirty).toBe(false);
    expect(tab.original).toBe("abcd");
  });

  it("marks oversized text files read-only and does not save them", async () => {
    stubFs({ size: 5 * 1024 * 1024, text: "big" });
    await useEditorStore.getState().openFile("/ws/big.txt");
    expect(fileTab().readOnly).toBe(true);
    invokeCmdMock.mockClear();
    await useEditorStore.getState().save("/ws/big.txt");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, expect.anything());
  });

  it("classifies images and reads a data url instead of text", async () => {
    stubFs({ size: 100, dataUrl: "data:image/png;base64,xxx" });
    await useEditorStore.getState().openFile("/ws/pic.png");
    const tab = fileTab();
    expect(tab.fileKind).toBe("image");
    expect(tab.dataUrl).toBe("data:image/png;base64,xxx");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, expect.anything());
  });

  it("opens PDF files in the editor workspace and reads binary data", async () => {
    stubFs({ size: 100, dataUrl: "data:application/pdf;base64,JVBERi0=" });
    await useEditorStore.getState().openFile("/ws/report.pdf");
    const tab = fileTab();
    expect(tab.fileKind).toBe("pdf");
    expect(tab.dataUrl).toBe("data:application/pdf;base64,JVBERi0=");
    expect(useEditorStore.getState().activeKey).toBe("/ws/report.pdf");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, {
      path: "/ws/report.pdf",
    });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, expect.anything());
  });

  it("opens pptx in the editor workspace and reads binary data url", async () => {
    stubFs({ size: 100, dataUrl: "data:application/octet-stream;base64,UEsDBA==" });
    await useEditorStore.getState().openFile("/ws/deck.pptx");
    const tab = fileTab();
    expect(tab.fileKind).toBe("office");
    expect(tab.dataUrl).toBe("data:application/octet-stream;base64,UEsDBA==");
    expect(tab.readOnly).toBe(false);
    expect(useEditorStore.getState().activeKey).toBe("/ws/deck.pptx");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, {
      path: "/ws/deck.pptx",
    });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, expect.anything());
  });

  it("keeps unsupported binaries inside the editor instead of jumping to Explorer", async () => {
    stubFs({ size: 100 });
    await useEditorStore.getState().openFile("/ws/app.exe");
    expect(useEditorStore.getState().tabs).toHaveLength(1);
    expect(fileTab().fileKind).toBe("unsupported");
    expect(useEditorStore.getState().activeKey).toBe("/ws/app.exe");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, expect.anything());
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, expect.anything());
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_STAT, { path: "/ws/app.exe" });
  });

  it("closeTab removes the tab and re-points active", async () => {
    stubFs({ size: 1, text: "x" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    await useEditorStore.getState().openFile("/ws/b.ts");
    useEditorStore.getState().closeTab("/ws/b.ts");
    expect(tabPaths()).toEqual(["/ws/a.ts"]);
    expect(useEditorStore.getState().activeKey).toBe("/ws/a.ts");
  });

  it("togglePinTab keeps pinned tabs first, even after drag reorder", async () => {
    stubFs({ size: 1, text: "x" });
    for (const p of ["/ws/a.ts", "/ws/b.ts", "/ws/c.ts"])
      await useEditorStore.getState().openFile(p);
    useEditorStore.getState().togglePinTab("/ws/c.ts");
    useEditorStore.getState().togglePinTab("/ws/b.ts");
    expect(tabPaths()).toEqual(["/ws/c.ts", "/ws/b.ts", "/ws/a.ts"]);
    useEditorStore.getState().reorderTab("/ws/a.ts", "/ws/c.ts", "before");
    expect(tabPaths()).toEqual(["/ws/c.ts", "/ws/b.ts", "/ws/a.ts"]);
    useEditorStore.getState().togglePinTab("/ws/c.ts");
    expect(tabPaths()).toEqual(["/ws/b.ts", "/ws/c.ts", "/ws/a.ts"]);
    expect(findFile("/ws/c.ts").pinned).toBe(false);
  });

  it("closeTabs closes the given tabs in one go", async () => {
    stubFs({ size: 1, text: "x" });
    for (const p of ["/ws/a.ts", "/ws/b.ts", "/ws/c.ts"])
      await useEditorStore.getState().openFile(p);
    useEditorStore.getState().closeTabs(["/ws/a.ts", "/ws/c.ts"]);
    expect(tabPaths()).toEqual(["/ws/b.ts"]);
  });
});

describe("editorStore opens files as coexisting tabs", () => {
  // 回归：根除"最多只能开两个标签"——每次打开新文件都追加常驻标签，互不顶替。
  it("keeps every distinct file as its own persistent tab", async () => {
    stubFs({ size: 1, text: "x" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    await useEditorStore.getState().openFile("/ws/b.ts");
    await useEditorStore.getState().openFile("/ws/c.ts");
    expect(tabPaths()).toEqual(["/ws/a.ts", "/ws/b.ts", "/ws/c.ts"]);
    expect(useEditorStore.getState().activeKey).toBe("/ws/c.ts");
  });
});

describe("editorStore diagnostics error tracking", () => {
  it("setFileErrors records a positive count and clears on zero", () => {
    useEditorStore.getState().setFileErrors("/ws/a.html", 3);
    expect(useEditorStore.getState().errorsByPath["/ws/a.html"]).toBe(3);
    useEditorStore.getState().setFileErrors("/ws/a.html", 0);
    expect(useEditorStore.getState().errorsByPath["/ws/a.html"]).toBeUndefined();
  });

  it("closeTab keeps the file's error count (decoupled from editor lifecycle)", async () => {
    stubFs({ size: 1, text: "x" });
    await useEditorStore.getState().openFile("/ws/a.ts");
    useEditorStore.getState().setFileErrors("/ws/a.ts", 2);
    useEditorStore.getState().closeTab("/ws/a.ts");
    // 错误标记与编辑器 model 解耦：关标签后文件树仍保留红标。
    expect(useEditorStore.getState().errorsByPath["/ws/a.ts"]).toBe(2);
  });

  it("loadPersistedErrors restores counts from the UI-pref snapshot", async () => {
    invokeCmdMock.mockImplementation((cmd: string) => {
      if (cmd === CMD.UI_PREF_GET) {
        return Promise.resolve(JSON.stringify({ "/ws/a.ts": 2, "/ws/b.css": 0, "/ws/c.json": 5 }));
      }
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().loadPersistedErrors();
    const errs = useEditorStore.getState().errorsByPath;
    expect(errs["/ws/a.ts"]).toBe(2);
    expect(errs["/ws/c.json"]).toBe(5);
    // 计数为 0 的条目不恢复。
    expect(errs["/ws/b.css"]).toBeUndefined();
  });

  it("loadPersistedErrors lets fresh in-session counts win over persisted ones", async () => {
    invokeCmdMock.mockImplementation((cmd: string) => {
      if (cmd === CMD.UI_PREF_GET) return Promise.resolve(JSON.stringify({ "/ws/a.ts": 9 }));
      return Promise.resolve(undefined);
    });
    useEditorStore.getState().setFileErrors("/ws/a.ts", 1);
    await useEditorStore.getState().loadPersistedErrors();
    expect(useEditorStore.getState().errorsByPath["/ws/a.ts"]).toBe(1);
  });
});

describe("editorStore diagnostics warning tracking", () => {
  it("setFileMarkers records error and warning counts independently", () => {
    useEditorStore.getState().setFileMarkers("/ws/a.html", 2, 3);
    expect(useEditorStore.getState().errorsByPath["/ws/a.html"]).toBe(2);
    expect(useEditorStore.getState().warningsByPath["/ws/a.html"]).toBe(3);
  });

  it("setFileMarkers clears either map on zero", () => {
    useEditorStore.getState().setFileMarkers("/ws/a.html", 2, 3);
    useEditorStore.getState().setFileMarkers("/ws/a.html", 0, 1);
    expect(useEditorStore.getState().errorsByPath["/ws/a.html"]).toBeUndefined();
    expect(useEditorStore.getState().warningsByPath["/ws/a.html"]).toBe(1);
  });

  it("setFileErrors preserves the existing warning count", () => {
    useEditorStore.getState().setFileMarkers("/ws/a.html", 1, 4);
    useEditorStore.getState().setFileErrors("/ws/a.html", 2);
    expect(useEditorStore.getState().errorsByPath["/ws/a.html"]).toBe(2);
    expect(useEditorStore.getState().warningsByPath["/ws/a.html"]).toBe(4);
  });

  it("loadPersistedErrors restores warning counts from their own snapshot", async () => {
    invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string }) => {
      if (cmd === CMD.UI_PREF_GET) {
        if (args?.key === PREF_KEY_EDITOR_WARNINGS) {
          return Promise.resolve(JSON.stringify({ "/ws/w.ts": 7 }));
        }
        return Promise.resolve(JSON.stringify({ "/ws/e.ts": 2 }));
      }
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().loadPersistedErrors();
    expect(useEditorStore.getState().errorsByPath["/ws/e.ts"]).toBe(2);
    expect(useEditorStore.getState().warningsByPath["/ws/w.ts"]).toBe(7);
  });
});

describe("editorStore revealRange", () => {
  it("opens the target file and records a reveal request with line range", async () => {
    stubFs({ size: 10, text: "line1\nline2\nline3" });
    useEditorStore.getState().revealRange("/ws/a.ts", 2, 3);
    // 同步部分：reveal 请求立即写入；openFile 是异步副作用。
    const req = useEditorStore.getState().revealRequest!;
    expect(req.path).toBe("/ws/a.ts");
    expect(req.startLine).toBe(2);
    expect(req.endLine).toBe(3);
    expect(typeof req.nonce).toBe("number");
  });

  it("re-reveals with a fresh nonce on repeated calls", () => {
    stubFs();
    useEditorStore.getState().revealRange("/ws/a.ts", 1, 1);
    const first = useEditorStore.getState().revealRequest!.nonce;
    // 强制时间推进，确保 Date.now() 取到不同值。
    const later = first + 1;
    vi.spyOn(Date, "now").mockReturnValue(later);
    useEditorStore.getState().revealRange("/ws/a.ts", 1, 1);
    expect(useEditorStore.getState().revealRequest!.nonce).toBe(later);
  });
});

describe("editorStore restoreSession", () => {
  it("reopens persisted tabs (tolerating legacy preview field) and restores active", async () => {
    invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string }) => {
      if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION) {
        // 旧快照仍带已废弃的 preview 字段：读取时忽略，标签照常恢复为常驻标签。
        return Promise.resolve(
          JSON.stringify({
            open: [
              { path: "/ws/a.ts", preview: false },
              { path: "/ws/b.ts", preview: true },
            ],
            active: "/ws/b.ts",
          }),
        );
      }
      if (cmd === CMD.FS_STAT) return Promise.resolve({ size: 3, is_file: true });
      if (cmd === CMD.FS_READ_TEXT) return Promise.resolve("content");
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().restoreSession();
    expect(tabPaths()).toEqual(["/ws/a.ts", "/ws/b.ts"]);
    expect(useEditorStore.getState().activeKey).toBe("/ws/b.ts");
  });

  it("restores an oversized active file as a placeholder without reading it", async () => {
    // 回归：3 GB 日志是激活标签，每次启动整文件读入导致 WebView2 OOM 闪退。
    invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string; path?: string }) => {
      if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION) {
        return Promise.resolve(
          JSON.stringify({
            open: [{ path: "/ws/a.ts" }, { path: "/ws/debug.log" }],
            active: "/ws/debug.log",
          }),
        );
      }
      if (cmd === CMD.FS_STAT) {
        const size = args?.path === "/ws/debug.log" ? 3 * 1024 ** 3 : 3;
        return Promise.resolve({ size, is_file: true });
      }
      if (cmd === CMD.FS_READ_TEXT) return Promise.resolve("content");
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().restoreSession();
    expect(tabPaths()).toEqual(["/ws/a.ts", "/ws/debug.log"]);
    expect(useEditorStore.getState().activeKey).toBe("/ws/debug.log");
    // 恢复本身不读内容；激活标签渲染时 EditorBody 调 ensureLoaded，按大小分级成占位。
    await useEditorStore.getState().ensureLoaded("/ws/debug.log");
    expect(findFile("/ws/debug.log").oversized).toBe(true);
    expect(findFile("/ws/debug.log").deferred).toBeNull();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, { path: "/ws/debug.log" });
  });

  it("skips files that no longer exist on disk (no error tab)", async () => {
    invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string; path?: string }) => {
      if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION) {
        return Promise.resolve(
          JSON.stringify({
            open: [
              { path: "/ws/a.ts", preview: false },
              { path: "/ws/gone.ts", preview: false },
            ],
            active: "/ws/gone.ts",
          }),
        );
      }
      if (cmd === CMD.FS_STAT) {
        return args?.path === "/ws/gone.ts"
          ? Promise.reject(new Error("ENOENT"))
          : Promise.resolve({ size: 3, is_file: true });
      }
      if (cmd === CMD.FS_READ_TEXT) return Promise.resolve("content");
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().restoreSession();
    expect(tabPaths()).toEqual(["/ws/a.ts"]);
    // 激活标签指向已消失文件 → 回退（不强行激活缺失项）。
    expect(useEditorStore.getState().activeKey).toBe("/ws/a.ts");
  });

  it("opens the home tab when no session snapshot is persisted", async () => {
    invokeCmdMock.mockImplementation(() => Promise.resolve(undefined));
    await useEditorStore.getState().restoreSession();
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: HOME_TAB_ID, kind: "home" }),
    ]);
    expect(useEditorStore.getState().activeKey).toBe(HOME_TAB_ID);
  });
});
