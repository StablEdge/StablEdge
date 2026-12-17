/**
 * 并排面板单测的共用工具：可测宽度、编辑器 store 里的一个已加载文件。
 * 组件替身见 `previewSplitTestHarness.tsx`。
 */
import { vi } from "vitest";
import { useEditorStore, type FileEditorTab } from "../../../stores/editorStore";
import { newFileTab } from "../../../stores/editorTabs";

/** jsdom 不排版：所有元素量出来都是这个宽度。 */
export function mockWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width,
    height: 600,
    right: width,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
}

export function loadedTab(path: string, content: string): FileEditorTab {
  return { ...newFileTab(path), loading: false, content, original: content };
}

/** 把一个已加载的文件放进编辑器 store（正文同时写进 `documentContentByPath`）。 */
export function seedEditor(tab: FileEditorTab) {
  useEditorStore.setState({
    tabs: [tab],
    activeKey: tab.id,
    documentContentByPath: { [tab.path]: tab.content },
  });
}
