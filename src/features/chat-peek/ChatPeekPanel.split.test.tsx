import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: vi.fn(async () => undefined),
}));
vi.mock("../../components/editor/MonacoEditor", async () => ({
  MonacoEditor: (await import("../editor/preview-split/previewSplitTestHarness")).MonacoStub,
}));

import { useFilePreviewModeStore } from "../../stores/filePreviewModeStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useEditorStore } from "../../stores/editorStore";
import { resetInlinePreviewRegistryForTest } from "../editor/disk-sync/inlinePreviewRegistry";
import { PREVIEW_SPLIT_MIN_WIDTH, PREVIEW_SPLIT_TEST_ID } from "../editor/preview-split/constants";
import { StoreFileBody } from "../editor/preview-split/previewSplitTestHarness";
import { loadedTab, mockWidth, seedEditor } from "../editor/preview-split/previewSplitTestUtils";
import { ChatPeekPanel } from "./ChatPeekPanel";

const PAGE = "D:/proj/page.html";

function peekTab() {
  return useEditorStore.getState().tabs[0];
}

beforeEach(() => {
  resetInlinePreviewRegistryForTest();
  useUiPreferences.setState({ values: {} });
  useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
  seedEditor(loadedTab(PAGE, "<p>hi</p>"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChatPeekPanel · 并排", () => {
  it("预览窗够宽时并排", async () => {
    mockWidth(PREVIEW_SPLIT_MIN_WIDTH + 200);
    useFilePreviewModeStore.getState().setViewMode(PAGE, "split");
    render(<ChatPeekPanel tab={peekTab()} settled />);
    expect(await screen.findByTestId("monaco")).toBeInTheDocument();
    expect(await screen.findByTestId("html-preview")).toBeInTheDocument();
  });

  it("预览窗太窄时退成预览单栏，不崩溃，并排按钮仍是选中态", async () => {
    mockWidth(PREVIEW_SPLIT_MIN_WIDTH - 100);
    useFilePreviewModeStore.getState().setViewMode(PAGE, "split");
    render(<ChatPeekPanel tab={peekTab()} settled />);
    expect(await screen.findByTestId("html-preview")).toBeInTheDocument();
    expect(screen.queryByTestId("monaco")).toBeNull();
    expect(screen.getByTestId(PREVIEW_SPLIT_TEST_ID.NARROW_HINT)).toBeInTheDocument();
    expect(screen.getByTestId("file-view-mode-split")).toHaveAttribute("aria-checked", "true");
  });

  it("在预览窗里切到并排，编辑器标签同步（共用 store）", async () => {
    mockWidth(PREVIEW_SPLIT_MIN_WIDTH + 200);
    render(
      <>
        <ChatPeekPanel tab={peekTab()} settled />
        <div data-testid="editor-side">
          <StoreFileBody path={PAGE} />
        </div>
      </>,
    );
    expect(screen.queryAllByTestId(PREVIEW_SPLIT_TEST_ID.ROOT)).toHaveLength(0);
    act(() => {
      fireEvent.click(screen.getByTestId("file-view-mode-split"));
    });
    expect(screen.getAllByTestId(PREVIEW_SPLIT_TEST_ID.ROOT)).toHaveLength(2);
  });
});
