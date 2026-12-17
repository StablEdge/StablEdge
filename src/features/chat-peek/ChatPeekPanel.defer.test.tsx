import { act, render, screen } from "@testing-library/react";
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
import { loadedTab, seedEditor } from "../editor/preview-split/previewSplitTestUtils";
import { ChatPeekPanel } from "./ChatPeekPanel";

const DOC = "D:/proj/notes.md";
const CODE = "D:/proj/main.ts";
const DOC_TEXT = "延迟挂载的正文";

function peekTab() {
  return useEditorStore.getState().tabs[0];
}

beforeEach(() => {
  resetInlinePreviewRegistryForTest();
  useUiPreferences.setState({ values: {} });
  useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChatPeekPanel · 入场动画结束前不挂文件内容", () => {
  it("Markdown 预览：settled 之前只有标题条和视图切换，settled 之后才渲染正文", async () => {
    seedEditor(loadedTab(DOC, `# 标题\n\n${DOC_TEXT}\n`));
    const { rerender } = render(<ChatPeekPanel tab={peekTab()} settled={false} />);
    // 标题条与视图切换按钮不受影响。
    expect(screen.getByText("notes.md")).toBeInTheDocument();
    expect(screen.getByTestId("file-view-mode-split")).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(DOC_TEXT)).toBeNull();
    expect(document.querySelector("article")).toBeNull();

    rerender(<ChatPeekPanel tab={peekTab()} settled />);
    expect(await screen.findByText(DOC_TEXT)).toBeInTheDocument();
  });

  it("代码文件：settled 之前不挂编辑器，settled 之后挂上", async () => {
    seedEditor(loadedTab(CODE, "export const a = 1;\n"));
    const { rerender } = render(<ChatPeekPanel tab={peekTab()} settled={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("monaco")).toBeNull();

    rerender(<ChatPeekPanel tab={peekTab()} settled />);
    expect(await screen.findByTestId("monaco")).toBeInTheDocument();
  });
});
