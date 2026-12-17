/**
 * 并排模式对周边功能的回归：对比视图优先、HTML 注释层、磁盘同步。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const disk = vi.hoisted(() => ({ page: "<p>v1</p>", pageMs: 1, css: "p{color:red}", cssMs: 1 }));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: vi.fn(async (cmd: string, args?: { path?: string }) => {
    const isCss = args?.path?.endsWith(".css") ?? false;
    if (cmd === CMD.FS_STAT) {
      const text = isCss ? disk.css : disk.page;
      return { size: text.length, is_file: true, modified_ms: isCss ? disk.cssMs : disk.pageMs };
    }
    if (cmd === CMD.FS_READ_TEXT) return isCss ? disk.css : disk.page;
    return undefined;
  }),
}));
vi.mock("../../../components/editor/MonacoEditor", async () => ({
  MonacoEditor: (await import("./previewSplitTestHarness")).MonacoStub,
}));
vi.mock("../side-by-side-diff/SideBySideDiffView", () => ({
  SideBySideDiffView: () => <div data-testid="diff-view" />,
}));

import { useEditorStore } from "../../../stores/editorStore";
import { useFilePreviewModeStore } from "../../../stores/filePreviewModeStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { __resetSessionStateForTests } from "../../../stores/editorPersistence";
import { useHtmlAnnotationStore } from "../html-annotations/htmlAnnotationStore";
import {
  refreshInlinePreviews,
  resetInlinePreviewRegistryForTest,
} from "../disk-sync/inlinePreviewRegistry";
import { useDiffViewStore } from "../side-by-side-diff/diffViewStore";
import { PREVIEW_SPLIT_TEST_ID } from "./constants";
import { StoreFileBody } from "./previewSplitTestHarness";
import { loadedTab, mockWidth, seedEditor } from "./previewSplitTestUtils";

const PAGE = "D:\\proj\\page.html";
const WIDE = 1000;
const SETTLE = { timeout: 2000 };

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const srcdoc = () => screen.getByTestId("html-preview").getAttribute("srcdoc") ?? "";

beforeEach(() => {
  Object.assign(disk, { page: "<p>v1</p>", pageMs: 1, css: "p{color:red}", cssMs: 1 });
  __resetSessionStateForTests();
  resetInlinePreviewRegistryForTest();
  useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
  useDiffViewStore.setState({ byPath: {} });
  useUiPreferences.setState({ values: {} });
  useWorkspaceStore.setState({ state: null });
  useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
  useFilePreviewModeStore.getState().setViewMode(PAGE, "split");
  mockWidth(WIDE);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("并排 · 对比视图优先", () => {
  it("打开对比时显示 diff，关掉后回到并排", async () => {
    seedEditor(loadedTab(PAGE, "<p>v1</p>"));
    render(<StoreFileBody path={PAGE} />);
    expect(await screen.findByTestId(PREVIEW_SPLIT_TEST_ID.ROOT)).toBeInTheDocument();
    act(() => useDiffViewStore.getState().open(PAGE));
    expect(screen.getByTestId("diff-panel-header")).toBeInTheDocument();
    expect(screen.queryByTestId(PREVIEW_SPLIT_TEST_ID.ROOT)).toBeNull();
    act(() => useDiffViewStore.getState().close(PAGE));
    expect(screen.getByTestId(PREVIEW_SPLIT_TEST_ID.ROOT)).toBeInTheDocument();
    expect(screen.getByTestId("monaco")).toBeInTheDocument();
  });
});

describe("并排 · HTML 注释层", () => {
  async function enterAnnotation(): Promise<HTMLIFrameElement> {
    const iframe = (await screen.findByTestId("html-preview")) as HTMLIFrameElement;
    await waitFor(() => expect(srcdoc()).toContain("v1"));
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<h1 id="title">Hello</h1>';
    const h1 = doc.getElementById("title")!;
    h1.getBoundingClientRect = () => rect(10, 20, 200, 40);
    iframe.getBoundingClientRect = () => rect(0, 0, 800, 600);
    doc.elementFromPoint = () => h1;
    fireEvent.click(screen.getByTestId("html-annotation-toggle"));
    fireEvent.click(screen.getByTestId("html-annotation-overlay"), { clientX: 50, clientY: 30 });
    expect(screen.getByTestId("html-annotation-comment")).toBeInTheDocument();
    return iframe;
  }

  it("左栏输入时暂缓替换 srcDoc；Esc 逐级退出后换上新内容", async () => {
    seedEditor(loadedTab(PAGE, "<p>v1</p>"));
    render(<StoreFileBody path={PAGE} />);
    const iframe = await enterAnnotation();

    act(() => useEditorStore.getState().setContent(PAGE, "<p>v2</p>"));
    await waitFor(() => screen.getByTestId("html-preview-refresh-held"), SETTLE);
    expect(srcdoc()).toContain("v1");

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-comment")).toBeNull();
    await waitFor(() => expect(srcdoc()).toContain("v2"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-overlay")).toBeNull();
    expect(screen.getByTestId("html-preview")).toBe(iframe);
  });

  it("焦点在左栏源码时 Esc 不退出注释模式", async () => {
    seedEditor(loadedTab(PAGE, "<p>v1</p>"));
    render(<StoreFileBody path={PAGE} />);
    await enterAnnotation();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    const monaco = screen.getByTestId("monaco");
    monaco.focus();
    fireEvent.keyDown(monaco, { key: "Escape" });
    expect(screen.getByTestId("html-annotation-overlay")).toBeInTheDocument();
  });

  it("切回源码后注释层卸载，不残留覆盖层和圆点", async () => {
    seedEditor(loadedTab(PAGE, "<p>v1</p>"));
    const { container } = render(<StoreFileBody path={PAGE} />);
    await enterAnnotation();
    act(() => useFilePreviewModeStore.getState().setViewMode(PAGE, "code"));
    expect(screen.queryByTestId("html-preview")).toBeNull();
    expect(container.querySelector('[data-testid^="html-annotation"]')).toBeNull();
    expect(screen.getByTestId("monaco")).toBeInTheDocument();
  });
});

describe("并排 · 磁盘同步", () => {
  it("外部改写未修改的 HTML：左右两栏一起更新", async () => {
    await useEditorStore.getState().openFile(PAGE);
    render(<StoreFileBody path={PAGE} />);
    await waitFor(() => expect(srcdoc()).toContain("v1"));
    expect((screen.getByTestId("monaco") as HTMLTextAreaElement).value).toBe("<p>v1</p>");

    Object.assign(disk, { page: "<p>v2!</p>", pageMs: 2 });
    await act(async () => {
      expect(await useEditorStore.getState().reloadOpenFromDisk()).toBe(1);
    });
    expect((screen.getByTestId("monaco") as HTMLTextAreaElement).value).toBe("<p>v2!</p>");
    await waitFor(() => expect(srcdoc()).toContain("v2!"), SETTLE);
  });

  it("改写引用的 CSS：右栏重新内联，触发计数为 1", async () => {
    const page = '<html><head><link rel="stylesheet" href="s.css"></head><body>x</body></html>';
    seedEditor(loadedTab(PAGE, page));
    render(<StoreFileBody path={PAGE} />);
    await waitFor(() => expect(srcdoc()).toContain("color:red"));
    Object.assign(disk, { css: "p{color:blue}", cssMs: 2 });
    await act(async () => {
      expect(await refreshInlinePreviews(["D:\\proj\\s.css"])).toBe(1);
    });
    await waitFor(() => expect(srcdoc()).toContain("color:blue"), SETTLE);
  });
});
