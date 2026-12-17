import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useFileRevealStore } from "../../stores/fileRevealStore";
import { __resetSessionStateForTests } from "../../stores/editorPersistence";
import { isFileTab } from "../../stores/editorTabs";
import {
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../../components/Layout/layoutPrefs";
import {
  closePeek,
  discardAndClosePeek,
  dismissPeek,
  openFilePeek,
  openWebPeek,
  pinPeek,
  useChatPeekStore,
} from "./chatPeekStore";
import { openChatFile, openChatUrl } from "./openFromChat";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const openExternalMock = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));
vi.mock("../../platform/shell", () => ({ openExternal: openExternalMock }));

function setEditorHidden(hidden: boolean) {
  useUiPreferences.setState({
    values: {
      [PREF_KEY_FILE_PANEL_HIDDEN]: "1",
      [PREF_KEY_CONVERSATION_HIDDEN]: "0",
      [PREF_KEY_EDITOR_PANEL_HIDDEN]: hidden ? "1" : "0",
      [PREF_KEY_TERMINAL_PANEL_HIDDEN]: "1",
    },
  });
}

/** 承载内容的标签（关掉最后一个标签时编辑器会补一个主页标签，这里不计）。 */
function tabIds(): string[] {
  return useEditorStore
    .getState()
    .tabs.filter((tab) => tab.kind !== "home")
    .map((tab) => tab.id);
}

function fileTab(path: string) {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === path);
  if (!tab || !isFileTab(tab)) throw new Error(`missing ${path}`);
  return tab;
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  invokeCmdMock.mockImplementation((cmd: string) => {
    if (cmd === CMD.FS_STAT) return Promise.resolve({ size: 10, is_file: true });
    if (cmd === CMD.FS_READ_TEXT) return Promise.resolve("line1\nline2\nline3");
    return Promise.resolve(undefined);
  });
  useEditorStore.setState({
    tabs: [],
    documentContentByPath: {},
    activeKey: null,
    revealRequest: null,
  });
  useChatPeekStore.setState({ target: null, openSeq: 0, confirmingDiscard: false });
  setEditorHidden(true);
});

describe("chat peek store", () => {
  it("borrows a new editor tab and returns it on close", async () => {
    await useEditorStore.getState().openFile("/ws/keep.ts");
    await openFilePeek("/ws/peek.ts", { start: 2, end: 3 });

    expect(useChatPeekStore.getState().target).toMatchObject({
      tabId: "/ws/peek.ts",
      ownsTab: true,
    });
    expect(useEditorStore.getState().revealRequest).toMatchObject({
      path: "/ws/peek.ts",
      startLine: 2,
    });
    // 隐藏着的编辑器栏仍停在原标签，不会在看不见的地方再挂一份预览文件。
    expect(useEditorStore.getState().activeKey).toBe("/ws/keep.ts");

    closePeek();
    expect(useChatPeekStore.getState().target).toBeNull();
    expect(tabIds()).toEqual(["/ws/keep.ts"]);
    expect(useEditorStore.getState().activeKey).toBe("/ws/keep.ts");
  });

  it("leaves a tab the user already had open", async () => {
    await useEditorStore.getState().openFile("/ws/a.ts");
    await openFilePeek("/ws/a.ts");
    expect(useChatPeekStore.getState().target?.ownsTab).toBe(false);
    closePeek();
    expect(tabIds()).toEqual(["/ws/a.ts"]);
  });

  it("asks before discarding unsaved edits, then drops the tab", async () => {
    await openFilePeek("/ws/a.ts");
    useEditorStore.getState().setContent("/ws/a.ts", "changed");

    closePeek();
    expect(useChatPeekStore.getState().confirmingDiscard).toBe(true);
    expect(useChatPeekStore.getState().target).not.toBeNull();

    discardAndClosePeek();
    expect(useChatPeekStore.getState().target).toBeNull();
    expect(tabIds()).toEqual([]);
  });

  it("keeps a dirty borrowed tab when replaced or dismissed", async () => {
    await openFilePeek("/ws/a.ts");
    useEditorStore.getState().setContent("/ws/a.ts", "changed");
    const seq = useChatPeekStore.getState().openSeq;

    await openFilePeek("/ws/b.ts");
    expect(useChatPeekStore.getState().openSeq).toBe(seq + 1);
    expect(fileTab("/ws/a.ts").dirty).toBe(true);

    dismissPeek();
    expect(tabIds()).toEqual(["/ws/a.ts"]);
  });

  it("pins into the editor: shows the editor pane and keeps the tab active", async () => {
    await openFilePeek("/ws/a.ts");
    pinPeek();
    expect(useChatPeekStore.getState().target).toBeNull();
    expect(useUiPreferences.getState().values[PREF_KEY_EDITOR_PANEL_HIDDEN]).toBe("0");
    expect(tabIds()).toEqual(["/ws/a.ts"]);
    expect(useEditorStore.getState().activeKey).toBe("/ws/a.ts");
  });

  it("opens web pages without activating them in the hidden editor", async () => {
    await useEditorStore.getState().openFile("/ws/keep.ts");
    openWebPeek("https://example.com/");
    const target = useChatPeekStore.getState().target;
    expect(target).toMatchObject({ kind: "web", ownsTab: true });
    expect(useEditorStore.getState().activeKey).toBe("/ws/keep.ts");
    closePeek();
    expect(tabIds()).toEqual(["/ws/keep.ts"]);
  });
});

describe("openFromChat routing", () => {
  it("opens an editor tab when the editor pane is visible", async () => {
    setEditorHidden(false);
    await openChatFile("/ws/a.ts", { range: { start: 2, end: 2 } });
    expect(useChatPeekStore.getState().target).toBeNull();
    expect(tabIds()).toEqual(["/ws/a.ts"]);
    expect(useFileRevealStore.getState().target?.path).toBe("/ws/a.ts");
  });

  it("opens the peek when the editor pane is hidden", async () => {
    await openChatFile("/ws/a.ts", {
      range: (content) => ({ start: content.split("\n").length, end: content.split("\n").length }),
    });
    expect(useChatPeekStore.getState().target?.tabId).toBe("/ws/a.ts");
    expect(useEditorStore.getState().revealRequest).toMatchObject({ startLine: 3, endLine: 3 });
  });

  it("direct open shows the editor pane instead of peeking", async () => {
    await openChatFile("/ws/a.ts", { direct: true });
    expect(useChatPeekStore.getState().target).toBeNull();
    expect(useUiPreferences.getState().values[PREF_KEY_EDITOR_PANEL_HIDDEN]).toBe("0");
  });

  it("routes urls: peek when hidden, system browser for direct or non-http", async () => {
    await openChatUrl("https://example.com/");
    expect(useChatPeekStore.getState().target?.kind).toBe("web");

    await openChatUrl("https://example.com/", { direct: true });
    await openChatUrl("mailto:a@b.c");
    expect(openExternalMock).toHaveBeenCalledTimes(2);
  });

  it("opens a browser tab when the editor pane is visible", async () => {
    setEditorHidden(false);
    await openChatUrl("https://example.com/");
    expect(useChatPeekStore.getState().target).toBeNull();
    expect(useEditorStore.getState().tabs.some((tab) => tab.kind === "browser")).toBe(true);
  });
});
