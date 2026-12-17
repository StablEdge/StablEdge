/**
 * 文本类文件（文本、代码、SVG 等）有未保存改动时，关闭前弹「保存 / 不保存 / 取消」（0.4.5，用户 11-17）。
 * Office 的原有确认见 officeSave.test。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { OfficeUnsavedDialogHost } from "./OfficeUnsavedDialogHost";
import {
  OFFICE_UNSAVED_CHOICE,
  closeEditorTabsGuarded,
  confirmUnsavedChanges,
  useOfficeUnsavedGuardStore,
} from "./officeUnsavedGuard";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
// 落盘后的 git 徽标 / 预览刷新与本用例无关。
vi.mock("../../stores/editorFileSync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/editorFileSync")>()),
  afterFileSaved: vi.fn(),
}));

const TS = "C:/w/main.ts";
const SVG = "C:/w/logo.svg";
const CLEAN = "C:/w/readme.md";
const DECK = "C:/w/deck.pptx";
const PLUGIN = "C:/w/board.canvas";

function textTab(path: string, dirty: boolean): FileEditorTab {
  return {
    ...newFileTab(path),
    loading: false,
    original: "old",
    content: dirty ? "new" : "old",
    dirty,
  };
}

function tabAt(path: string): FileEditorTab | undefined {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === path);
  return tab && isFileTab(tab) ? tab : undefined;
}

async function waitForDialog(): Promise<void> {
  await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
}

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
  useEditorStore.setState({
    tabs: [textTab(TS, true), textTab(SVG, true), textTab(CLEAN, false)],
    activeKey: TS,
    documentContentByPath: {},
  });
});

describe("文本类文件关闭确认", () => {
  it("取消：标签不关，改动还在", async () => {
    const closing = closeEditorTabsGuarded([TS]);
    await waitForDialog();
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual([TS]);
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
    await closing;
    expect(tabAt(TS)).toMatchObject({ dirty: true, content: "new" });
  });

  it("不保存：撤回改动后关闭，不写盘", async () => {
    const closing = closeEditorTabsGuarded([TS]);
    await waitForDialog();
    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await closing;
    expect(tabAt(TS)).toBeUndefined();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, expect.anything());
  });

  it("保存：写盘成功后关闭", async () => {
    const closing = closeEditorTabsGuarded([TS]);
    await waitForDialog();
    await act(() => useOfficeUnsavedGuardStore.getState().save());
    await closing;
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, { path: TS, content: "new" });
    expect(tabAt(TS)).toBeUndefined();
  });

  it("保存失败：确认框保留并显示原因，标签不关", async () => {
    invokeCmd.mockRejectedValue(new Error("disk full"));
    void closeEditorTabsGuarded([TS]);
    await waitForDialog();
    await act(() => useOfficeUnsavedGuardStore.getState().save());
    const state = useOfficeUnsavedGuardStore.getState();
    expect(state.pending?.paths).toEqual([TS]);
    expect(state.error).toContain("disk full");
    expect(tabAt(TS)?.dirty).toBe(true);
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
  });

  it("保存失败：确认框里出现 role=alert 的红字并附带原因，不静默", async () => {
    invokeCmd.mockRejectedValue(new Error("disk full"));
    render(<OfficeUnsavedDialogHost />);
    const closing = closeEditorTabsGuarded([TS]);
    await waitForDialog();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("保存失败");
    expect(alert).toHaveTextContent("disk full");
    expect(alert).toHaveClass("text-danger");
    // 确认框留着，用户可以改选「不保存」或「取消」。
    expect(screen.getByText("有未保存的修改")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "不保存" })).toBeEnabled();

    const cancelButtons = screen.getAllByRole("button", { name: "取消" });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    await closing;
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(tabAt(TS)?.dirty).toBe(true);
  });

  it("批量关闭：只列有改动的文件、只问一次，选不保存后全部关闭", async () => {
    const closing = closeEditorTabsGuarded([TS, SVG, CLEAN]);
    await waitForDialog();
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual([TS, SVG]);
    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await closing;
    expect(useEditorStore.getState().tabs.filter(isFileTab)).toEqual([]);
  });

  it("退出应用时 Office 与文本文件一起列出", async () => {
    const deck: FileEditorTab = { ...newFileTab(DECK), fileKind: "office", dirty: true };
    useEditorStore.setState((s) => ({ tabs: [...s.tabs, deck] }));
    const choice = confirmUnsavedChanges();
    await waitForDialog();
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual([TS, SVG, DECK]);
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
    await expect(choice).resolves.toBe(OFFICE_UNSAVED_CHOICE.CANCELLED);
  });

  it("插件编辑器标签不在这里确认（由插件自己的离开确认处理）", async () => {
    const binding = { pluginId: "p", editorId: "e", instanceId: null };
    useEditorStore.setState({ tabs: [{ ...textTab(PLUGIN, true), pluginEditor: binding }] });
    await expect(confirmUnsavedChanges([PLUGIN])).resolves.toBe(OFFICE_UNSAVED_CHOICE.SAVED);
    expect(useOfficeUnsavedGuardStore.getState().pending).toBeNull();
  });
});
