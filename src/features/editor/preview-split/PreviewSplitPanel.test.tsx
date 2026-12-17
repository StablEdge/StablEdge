import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: vi.fn(async () => undefined),
}));
vi.mock("../../../components/editor/MonacoEditor", async () => ({
  MonacoEditor: (await import("./previewSplitTestHarness")).MonacoStub,
}));

import { useEditorStore } from "../../../stores/editorStore";
import { useFilePreviewModeStore } from "../../../stores/filePreviewModeStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { resetInlinePreviewRegistryForTest } from "../disk-sync/inlinePreviewRegistry";
import {
  PREF_KEY_EDITOR_PREVIEW_SPLIT_RATIO,
  PREVIEW_SPLIT_MIN_WIDTH,
  PREVIEW_SPLIT_TEST_ID,
} from "./constants";
import { StoreFileBody } from "./previewSplitTestHarness";
import { loadedTab, mockWidth, seedEditor } from "./previewSplitTestUtils";

const HTML = "D:\\proj\\page.html";
const WIDE = 1000;
/** HtmlPreview 防抖 300ms，等待留足余量。 */
const SETTLE = { timeout: 2000 };
const realSetPref = useUiPreferences.getState().set;

function renderSplit(path: string, content: string) {
  seedEditor(loadedTab(path, content));
  useFilePreviewModeStore.getState().setViewMode(path, "split");
  return render(<StoreFileBody path={path} />);
}

beforeEach(() => {
  resetInlinePreviewRegistryForTest();
  useUiPreferences.setState({ values: {}, set: realSetPref });
  useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
  Element.prototype.setPointerCapture = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PreviewSplitPanel", () => {
  it("并排：左 Monaco、右 HTML 预览同时出现", async () => {
    mockWidth(WIDE);
    renderSplit(HTML, "<p>hi</p>");
    expect(await screen.findByTestId("monaco")).toBeInTheDocument();
    expect(await screen.findByTestId("html-preview")).toBeInTheDocument();
    expect(screen.queryByTestId(PREVIEW_SPLIT_TEST_ID.NARROW_HINT)).toBeNull();
  });

  it("窄宽度只显示预览一栏并给出提示，不改写用户选择", async () => {
    mockWidth(PREVIEW_SPLIT_MIN_WIDTH - 1);
    renderSplit(HTML, "<p>hi</p>");
    expect(await screen.findByTestId("html-preview")).toBeInTheDocument();
    expect(screen.queryByTestId("monaco")).toBeNull();
    expect(screen.getByTestId(PREVIEW_SPLIT_TEST_ID.NARROW_HINT)).toBeInTheDocument();
    const key = HTML.replace(/\\/g, "/").toLocaleLowerCase();
    expect(useFilePreviewModeStore.getState().modeByPath[key]).toBe("split");
  });

  it("拖动分隔条：pointermove 期间不写偏好，pointerup 只写一次", async () => {
    mockWidth(WIDE);
    const set = vi.fn(useUiPreferences.getState().set);
    useUiPreferences.setState({ set });
    const { container } = renderSplit(HTML, "<p>hi</p>");
    await screen.findByTestId("monaco");
    const handle = container.querySelector(".cursor-col-resize") as HTMLElement;
    const codePane = screen.getByTestId(PREVIEW_SPLIT_TEST_ID.CODE_PANE);

    fireEvent.pointerDown(handle, { clientX: WIDE / 2 });
    for (const clientX of [550, 600, 650]) {
      act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX }));
      });
    }
    expect(codePane.style.flex).toBe("0 0 65%");
    expect(set).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup"));
    });
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(PREF_KEY_EDITOR_PREVIEW_SPLIT_RATIO, "0.65");
    expect(codePane.style.flex).toBe("0 0 65%");
  });

  it("只按下不拖动就松手：不写偏好", async () => {
    mockWidth(WIDE);
    const set = vi.fn(useUiPreferences.getState().set);
    useUiPreferences.setState({ set });
    const { container } = renderSplit(HTML, "<p>hi</p>");
    await screen.findByTestId("monaco");
    fireEvent.pointerDown(container.querySelector(".cursor-col-resize") as HTMLElement);
    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup"));
    });
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    ["loading", { loading: true }],
    ["deferred", { deferred: "manual" as const }],
    ["error", { error: "boom" }],
    ["oversized", { oversized: true }],
  ])("文件处于 %s 状态时退成单个主体", (_name, patch) => {
    mockWidth(WIDE);
    seedEditor({ ...loadedTab(HTML, "<p>hi</p>"), ...patch });
    useFilePreviewModeStore.getState().setViewMode(HTML, "split");
    render(<StoreFileBody path={HTML} />);
    expect(screen.queryByTestId(PREVIEW_SPLIT_TEST_ID.ROOT)).toBeNull();
  });

  it("Markdown 右栏渲染 Markdown 预览，CSV 右栏渲染表格", async () => {
    mockWidth(WIDE);
    const md = renderSplit("D:/proj/readme.md", "# Title Here");
    expect(await screen.findByTestId("monaco")).toBeInTheDocument();
    const mdPane = screen.getByTestId(PREVIEW_SPLIT_TEST_ID.PREVIEW_PANE);
    await waitFor(() => expect(mdPane.querySelector("h1")?.textContent).toContain("Title Here"));
    md.unmount();

    renderSplit("D:/proj/data.csv", "a,b\n1,2");
    const csvPane = screen.getByTestId(PREVIEW_SPLIT_TEST_ID.PREVIEW_PANE);
    expect(csvPane.querySelector("table")).not.toBeNull();
    expect(screen.getByTestId("monaco")).toBeInTheDocument();
  });

  it("左栏输入后右栏 srcDoc 在防抖后更新，标签标记为未保存", async () => {
    mockWidth(WIDE);
    renderSplit(HTML, "<p>v1</p>");
    const iframe = (await screen.findByTestId("html-preview")) as HTMLIFrameElement;
    await waitFor(() => expect(iframe.getAttribute("srcdoc")).toContain("v1"));

    fireEvent.change(screen.getByTestId("monaco"), { target: { value: "<p>v2</p>" } });
    expect(iframe.getAttribute("srcdoc")).toContain("v1");
    await waitFor(() => expect(iframe.getAttribute("srcdoc")).toContain("v2"), SETTLE);
    const tab = useEditorStore.getState().tabs[0];
    expect(tab.kind === "file" && tab.dirty).toBe(true);
    expect(screen.getByTestId("html-preview")).toBe(iframe);
  });
});
