import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { initI18n } from "../../../../i18n";
import { useThemeStore } from "../../../../stores/themeStore";
import { setChatColumnCustomWidth } from "../../../../stores/chatColumnWidthActions";
import {
  CHAT_COLUMN_CUSTOM_MIN_PX,
  DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
} from "../../../../shared/theme/chatLayout";
import { SETTINGS_SEARCH_SECTIONS } from "../../../conversation-search/settingsSearchIndex";
import { ChatLayoutMenuSection } from "../../../chat-workspace/ChatLayoutMenuSection";
import { SETTINGS_NUMBER_INPUT_WIDTH } from "../../ui/settingsStyles";
import { ChatColumnWidthRows } from "./ChatColumnWidthRows";

function input(): HTMLInputElement {
  return screen.getByTestId("chat-column-custom-width-input") as HTMLInputElement;
}

describe("设置 › 通用 › 对话 ›「自定义宽度」", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useThemeStore.setState({
      chatColumnWidth: "auto",
      chatColumnCustomWidthPx: DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
    });
  });

  it("档位下拉与自定义像素两行都在", () => {
    render(<ChatColumnWidthRows />);
    expect(screen.getByText("对话区宽度")).toBeInTheDocument();
    expect(screen.getByText("自定义宽度")).toBeInTheDocument();
  });

  it("输入框固定宽度、不收缩，不会被同排的「恢复默认」挤没（P-028）", () => {
    render(<ChatColumnWidthRows />);
    const classes = input().className.split(/\s+/);
    expect(classes).toContain(SETTINGS_NUMBER_INPUT_WIDTH);
    expect(classes).toContain("shrink-0");
    expect(classes).not.toContain("flex-1");
    expect(classes).not.toContain("w-full");
  });

  it("显示 store 里的像素值；拖动手柄改了值，这里实时跟着变", () => {
    render(<ChatColumnWidthRows />);
    expect(input().value).toBe(String(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX));
    act(() => setChatColumnCustomWidth(1100));
    expect(input().value).toBe("1100");
  });

  it("填写后失焦：切到「自定义」并保存；越界的夹到下限", () => {
    render(<ChatColumnWidthRows />);
    fireEvent.change(input(), { target: { value: "1000" } });
    fireEvent.blur(input());
    expect(useThemeStore.getState().chatColumnWidth).toBe("custom");
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(1000);
    fireEvent.change(input(), { target: { value: "100" } });
    fireEvent.blur(input());
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
    expect(input().value).toBe(String(CHAT_COLUMN_CUSTOM_MIN_PX));
  });

  it("范围提示只在输入越界时出现", () => {
    render(<ChatColumnWidthRows />);
    expect(screen.queryByText(/超出范围会取最近的边界值/)).toBeNull();
    fireEvent.change(input(), { target: { value: "100" } });
    expect(screen.getByText(/超出范围会取最近的边界值/)).toBeInTheDocument();
    fireEvent.change(input(), { target: { value: "1000" } });
    expect(screen.queryByText(/超出范围会取最近的边界值/)).toBeNull();
  });

  it("「恢复默认」回到自动档与默认像素", () => {
    useThemeStore.setState({ chatColumnWidth: "custom", chatColumnCustomWidthPx: 1500 });
    render(<ChatColumnWidthRows />);
    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(useThemeStore.getState().chatColumnWidth).toBe("auto");
    expect(useThemeStore.getState().chatColumnCustomWidthPx).toBe(
      DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
    );
  });

  it("设置搜索能搜到「自定义宽度」", () => {
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain(
      "general.chatColumnCustomWidth.title",
    );
  });

  it("顶部栏「对话布局」分区只放四个固定档；处于自定义时四档不选中，下方标出当前像素", () => {
    useThemeStore.setState({ chatColumnWidth: "custom", chatColumnCustomWidthPx: 1100 });
    render(<ChatLayoutMenuSection />);
    const width = screen.getByRole("radiogroup", { name: "对话区宽度" });
    const radios = Array.from(width.querySelectorAll('[role="radio"]'));
    expect(radios).toHaveLength(4);
    expect(width.textContent).not.toContain("自定义");
    for (const radio of radios) expect(radio).toHaveAttribute("aria-checked", "false");
    const note = screen.getByTestId("chat-layout-custom-width");
    expect(note.textContent).toContain("当前为自定义");
    expect(note.textContent).toContain("1100");
  });

  it("顶部栏「对话布局」分区：不是自定义档时不显示自定义提示", () => {
    useThemeStore.setState({ chatColumnWidth: "wide" });
    render(<ChatLayoutMenuSection />);
    expect(screen.queryByTestId("chat-layout-custom-width")).toBeNull();
  });
});
