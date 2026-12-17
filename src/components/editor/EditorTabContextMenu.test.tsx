/**
 * 标签右键「关闭其他 / 关闭全部」：有未保存改动的标签一起列入，关闭前统一确认（0.4.5，用户 11-17）。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOfficeUnsavedGuardStore } from "../../features/office-save/officeUnsavedGuard";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { EditorTabContextMenu } from "./EditorTabContextMenu";

const DIRTY = "C:/w/draft.ts";
const CLICKED = "C:/w/clicked.ts";
const PINNED = "C:/w/pinned.ts";

function fileTab(path: string, extra: Partial<FileEditorTab> = {}): FileEditorTab {
  return { ...newFileTab(path), loading: false, original: "old", content: "old", ...extra };
}

function renderMenu(tabId: string): void {
  render(
    <EditorTabContextMenu
      menu={{ tabId, x: 10, y: 20 }}
      tabs={useEditorStore.getState().tabs}
      paneId="pane-1"
      canSplit={false}
      onClose={vi.fn()}
    />,
  );
}

const item = (key: string) =>
  screen.getByRole("menuitem", { name: new RegExp(key.replace(".", "\\.")) });

function openPaths(): string[] {
  return useEditorStore
    .getState()
    .tabs.filter(isFileTab)
    .map((tab) => tab.path);
}

async function waitForDialog(): Promise<void> {
  await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
}

beforeEach(() => {
  useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
  useEditorStore.setState({
    tabs: [
      fileTab(PINNED, { pinned: true }),
      fileTab(DIRTY, { content: "new", dirty: true }),
      fileTab(CLICKED),
    ],
    activeKey: CLICKED,
    documentContentByPath: {},
  });
});

describe("EditorTabContextMenu 批量关闭", () => {
  it("关闭其他：有改动的标签列入确认，取消则一个都不关；固定标签不动", async () => {
    renderMenu(CLICKED);
    fireEvent.click(item("tabMenu.closeOthers"));
    await waitForDialog();
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual([DIRTY]);
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).toBeNull());
    expect(openPaths()).toEqual([PINNED, DIRTY, CLICKED]);
  });

  it("关闭全部：选不保存后连固定标签和有改动的标签一起关", async () => {
    renderMenu(CLICKED);
    fireEvent.click(item("tabMenu.closeAll"));
    await waitForDialog();
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual([DIRTY]);
    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await vi.waitFor(() => expect(openPaths()).toEqual([]));
  });
});
