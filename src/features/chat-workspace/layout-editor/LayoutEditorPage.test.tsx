import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const applySnapshot = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../applyWorkspaceLayoutSnapshot", () => ({
  applyWorkspaceLayoutSnapshot: applySnapshot,
}));
vi.mock("../../../components/Layout/projectFiles/NamePromptModal", () => ({
  NamePromptModal: () => <div>name-prompt</div>,
}));

import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_CHAT_PEEK_SIDE } from "../../chat-peek/peekDockPrefs";
import { useLayoutEditStore } from "../layoutEditStore";
import { LayoutEditorPage } from "./LayoutEditorPage";

const HIDE_LABEL = "layoutEditor.hidePane";
const TRAY_CHIP_TITLE = "layoutEditor.trayChipHint";

async function renderWithCodePreset() {
  const user = userEvent.setup();
  render(<LayoutEditorPage />);
  await user.click(screen.getByRole("option", { name: /layoutPreset\.code/ }));
  return user;
}

describe("LayoutEditorPage", () => {
  beforeEach(() => {
    applySnapshot.mockClear();
    useUiPreferences.setState({ loaded: true, values: {} });
    useLayoutEditStore.getState().enter();
  });

  it("✕ 把板块收进托盘，预设标为未保存，撤销后回来", async () => {
    const user = await renderWithCodePreset();
    const closable = screen.getAllByLabelText(HIDE_LABEL).length;
    expect(screen.queryByText("layoutEditor.unsaved")).toBeNull();

    await user.click(screen.getAllByLabelText(HIDE_LABEL)[0]);
    expect(screen.getAllByLabelText(HIDE_LABEL)).toHaveLength(closable - 1);
    expect(screen.getAllByTitle(TRAY_CHIP_TITLE)).toHaveLength(1);
    expect(screen.getByText("layoutEditor.unsaved")).toBeTruthy();

    await user.click(screen.getByLabelText("layoutEditor.undo"));
    expect(screen.getAllByLabelText(HIDE_LABEL)).toHaveLength(closable);
    expect(screen.queryAllByTitle(TRAY_CHIP_TITLE)).toHaveLength(0);
  });

  it("点托盘里的板块恢复显示，Ctrl+Z 撤销", async () => {
    const user = await renderWithCodePreset();
    const closable = screen.getAllByLabelText(HIDE_LABEL).length;
    await user.click(screen.getAllByLabelText(HIDE_LABEL)[0]);
    await user.click(screen.getByTitle(TRAY_CHIP_TITLE));
    expect(screen.getAllByLabelText(HIDE_LABEL)).toHaveLength(closable);

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(screen.getAllByLabelText(HIDE_LABEL)).toHaveLength(closable - 1);
  });

  it("应用后写回布局并退出编辑", async () => {
    const user = await renderWithCodePreset();
    await user.click(screen.getByText("layoutEditor.apply"));
    expect(applySnapshot).toHaveBeenCalledOnce();
    expect(useLayoutEditStore.getState().editing).toBe(false);
  });

  it("编辑器隐藏时点对话里的文件，画布上滑出临时编辑器；点别处收起", async () => {
    const user = userEvent.setup();
    render(<LayoutEditorPage />);
    const preview = screen.getByLabelText("layoutEditor.peekPreview");
    expect(preview.getAttribute("aria-pressed")).toBe("false");

    await user.click(screen.getByTitle("layoutEditor.peekTrigger"));
    expect(preview.getAttribute("aria-pressed")).toBe("true");

    await user.click(screen.getByText("layoutEditor.trayLabel"));
    expect(preview.getAttribute("aria-pressed")).toBe("true");
    const canvas = document.querySelector("[data-layout-canvas]");
    if (!canvas) throw new Error("canvas missing");
    fireEvent.pointerDown(canvas);
    expect(preview.getAttribute("aria-pressed")).toBe("false");
  });

  it("编辑器已显示时不能预览临时编辑器", async () => {
    const user = await renderWithCodePreset();
    const preview = screen.getByLabelText("layoutEditor.peekPreview");
    expect(preview.getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByTitle("layoutEditor.peekTrigger"));
    expect(preview.getAttribute("aria-pressed")).toBe("false");
  });

  it("应用时一并保存临时编辑器的侧别", async () => {
    const user = userEvent.setup();
    render(<LayoutEditorPage />);
    await user.click(screen.getByRole("radio", { name: "layoutEditor.peekSideRight" }));
    await user.click(screen.getByText("layoutEditor.apply"));
    expect(useUiPreferences.getState().values[PREF_KEY_CHAT_PEEK_SIDE]).toBe("right");
  });

  it("取消不写回", async () => {
    const user = await renderWithCodePreset();
    await user.click(screen.getByText("layoutEditor.cancel"));
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(useLayoutEditStore.getState().editing).toBe(false);
  });
});
