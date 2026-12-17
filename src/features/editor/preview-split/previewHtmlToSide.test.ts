import { beforeEach, describe, expect, it, vi } from "vitest";

const reload = vi.hoisted(() => ({
  reloadLocalPreviewIfChanged: vi.fn(async () => false),
  recordLocalPreviewBaseline: vi.fn(async () => undefined),
}));

// invokeCommand：拆分屏会改 UI 偏好，500ms 防抖后经它落盘；node 项目不走 setup.ts 的取消，
// 机器忙时定时器在本文件后面的用例里到点，缺这个导出就报未处理错误（gate-046-8）。
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => undefined),
  invokeCommand: vi.fn(async () => undefined),
  CommandError: { is: () => false },
}));
vi.mock("../../../stores/localPreviewReload", () => reload);

import { EDITOR_DEFAULT_PANE_ID, EDITOR_MAX_PANES } from "../../../components/editor/constants";
import { previewHtmlToSide } from "../../../components/editor/htmlOpen";
import { useEditorStore } from "../../../stores/editorStore";
import { isBrowserTab, newFileTab } from "../../../stores/editorTabs";
import {
  __resetWorkspaceLayoutForTests,
  useWorkspaceLayoutStore,
} from "../../../stores/workspaceLayoutStore";
import { WORKSPACE_SPLIT_DIRECTION } from "../../../stores/workspaceLayoutTree";
import { findRightEditorPaneId } from "./rightEditorPane";

const PAGE_PATH = "/ws/site/index.html";
const PAGE_NAME = "index.html";
const LEFT = EDITOR_DEFAULT_PANE_ID;

const editor = () => useEditorStore.getState();
const paneIds = () => useWorkspaceLayoutStore.getState().editorPaneIds;
const rightOfLeft = () => findRightEditorPaneId(useWorkspaceLayoutStore.getState().root, LEFT);

function browserTabId(): string {
  const tab = editor().tabs.find(isBrowserTab);
  if (!tab) throw new Error("no browser tab");
  return tab.id;
}

/** 左侧分屏组里只开着这份 HTML 的代码标签，且它是焦点。 */
function openCodeTab(): string {
  const code = newFileTab(PAGE_PATH);
  useEditorStore.setState({
    tabs: [code],
    activeKey: code.id,
    panes: [{ id: LEFT, activeTabId: code.id }],
    activePaneId: LEFT,
    tabPaneId: { [code.id]: LEFT },
    tabKindPane: {},
  });
  return code.id;
}

function expectFocusOnCode(codeId: string): void {
  expect(editor().activeKey).toBe(codeId);
  expect(editor().activePaneId).toBe(LEFT);
  expect(editor().tabPaneId[codeId]).toBe(LEFT);
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetWorkspaceLayoutForTests();
});

describe("previewHtmlToSide", () => {
  it("右边没有分屏组：新拆一个放浏览器标签，焦点回到代码标签", () => {
    const codeId = openCodeTab();
    previewHtmlToSide(PAGE_PATH, PAGE_NAME, LEFT);
    const right = rightOfLeft();
    expect(paneIds()).toHaveLength(2);
    expect(right).not.toBeNull();
    expect(editor().tabPaneId[browserTabId()]).toBe(right);
    expect(editor().panes.find((pane) => pane.id === right)?.activeTabId).toBe(browserTabId());
    expectFocusOnCode(codeId);
    expect(reload.recordLocalPreviewBaseline).toHaveBeenCalledWith(browserTabId(), PAGE_PATH);
  });

  it("右边已有分屏组：把浏览器标签移过去，不再拆新组", () => {
    const codeId = openCodeTab();
    editor().splitPane(WORKSPACE_SPLIT_DIRECTION.ROW, LEFT);
    const right = rightOfLeft();
    previewHtmlToSide(PAGE_PATH, PAGE_NAME, LEFT);
    expect(paneIds()).toHaveLength(2);
    expect(editor().tabPaneId[browserTabId()]).toBe(right);
    expectFocusOnCode(codeId);
  });

  it("浏览器标签已在右侧：只激活并按需重载，不重复移动", () => {
    const codeId = openCodeTab();
    previewHtmlToSide(PAGE_PATH, PAGE_NAME, LEFT);
    const right = rightOfLeft();
    const tabId = browserTabId();
    const { moveTabToPane, splitPaneWithTab } = editor();
    const moveSpy = vi.fn(moveTabToPane);
    const splitSpy = vi.fn(splitPaneWithTab);
    useEditorStore.setState({ moveTabToPane: moveSpy, splitPaneWithTab: splitSpy });
    previewHtmlToSide(PAGE_PATH, PAGE_NAME, LEFT);
    expect(moveSpy).not.toHaveBeenCalled();
    expect(splitSpy).not.toHaveBeenCalled();
    expect(paneIds()).toHaveLength(2);
    expect(editor().tabs.filter(isBrowserTab)).toHaveLength(1);
    expect(editor().tabPaneId[tabId]).toBe(right);
    expect(reload.reloadLocalPreviewIfChanged).toHaveBeenCalledWith(tabId);
    expectFocusOnCode(codeId);
    useEditorStore.setState({ moveTabToPane, splitPaneWithTab });
  });

  it("右边已有分屏组时走 moveTabToPane（而不是再拆）", () => {
    openCodeTab();
    editor().splitPane(WORKSPACE_SPLIT_DIRECTION.ROW, LEFT);
    const { moveTabToPane, splitPaneWithTab } = editor();
    const moveSpy = vi.fn(moveTabToPane);
    const splitSpy = vi.fn(splitPaneWithTab);
    useEditorStore.setState({ moveTabToPane: moveSpy, splitPaneWithTab: splitSpy });
    previewHtmlToSide(PAGE_PATH, PAGE_NAME, LEFT);
    expect(moveSpy).toHaveBeenCalledWith(browserTabId(), rightOfLeft());
    expect(splitSpy).not.toHaveBeenCalled();
    useEditorStore.setState({ moveTabToPane, splitPaneWithTab });
  });

  it("已有同页标签（在别处）：仍调用 reloadLocalPreviewIfChanged，且被移到右侧", () => {
    const codeId = openCodeTab();
    editor().openBrowserTab({ url: "file:///ws/site/index.html" });
    const tabId = browserTabId();
    editor().selectTabInPane(LEFT, codeId);
    previewHtmlToSide(PAGE_PATH, PAGE_NAME, LEFT);
    expect(reload.reloadLocalPreviewIfChanged).toHaveBeenCalledWith(tabId);
    expect(reload.recordLocalPreviewBaseline).not.toHaveBeenCalled();
    expect(editor().tabPaneId[tabId]).toBe(rightOfLeft());
    expectFocusOnCode(codeId);
  });

  it("分屏组已到上限且右边没有分屏组：退化为在原分屏组打开，不抛错", () => {
    openCodeTab();
    while (paneIds().length < EDITOR_MAX_PANES) {
      editor().splitPane(WORKSPACE_SPLIT_DIRECTION.COLUMN, LEFT);
    }
    expect(rightOfLeft()).toBeNull();
    expect(() => previewHtmlToSide(PAGE_PATH, PAGE_NAME, LEFT)).not.toThrow();
    expect(paneIds()).toHaveLength(EDITOR_MAX_PANES);
    const tabId = browserTabId();
    expect(editor().tabPaneId[tabId]).toBe(LEFT);
    // 同组里再把焦点还给代码标签，浏览器标签就被盖住了：保持现有行为，让它可见。
    expect(editor().activeKey).toBe(tabId);
  });
});
