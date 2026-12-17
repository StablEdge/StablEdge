import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AnnotatorToolbar, type AnnotatorToolbarProps } from "./AnnotatorToolbar";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

function renderToolbar(overrides: Partial<AnnotatorToolbarProps> = {}) {
  const props: AnnotatorToolbarProps = {
    tool: "rect",
    colorId: "red",
    lineWidthTier: "medium",
    fontSizeTier: "medium",
    canUndo: false,
    canRedo: false,
    hasSelection: false,
    onToolChange: vi.fn(),
    onColorChange: vi.fn(),
    onLineWidthChange: vi.fn(),
    onFontSizeChange: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
  render(<AnnotatorToolbar {...props} />);
  return props;
}

describe("AnnotatorToolbar", () => {
  it("撤销 / 重做按 canUndo / canRedo 置灰", () => {
    renderToolbar({ canUndo: true });
    expect(screen.getByLabelText("imageEditor.undo")).toBeEnabled();
    expect(screen.getByLabelText("imageEditor.redo")).toBeDisabled();
    expect(screen.getByLabelText("imageEditor.deleteSelected")).toBeDisabled();
  });

  it("画形状工具显示颜色和线宽", () => {
    renderToolbar();
    expect(screen.getByLabelText("imageEditor.color.red")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("imageEditor.lineWidth.thin")).toBeInTheDocument();
    expect(screen.queryByLabelText("imageEditor.fontSize.small")).toBeNull();
  });

  it("文字工具显示字号而非线宽", () => {
    renderToolbar({ tool: "text" });
    expect(screen.getByLabelText("imageEditor.fontSize.small")).toBeInTheDocument();
    expect(screen.queryByLabelText("imageEditor.lineWidth.thin")).toBeNull();
  });

  it("选择工具不显示颜色和粗细", () => {
    renderToolbar({ tool: "select" });
    expect(screen.queryByLabelText("imageEditor.color.red")).toBeNull();
    expect(screen.queryByLabelText("imageEditor.lineWidth.thin")).toBeNull();
  });

  it("点工具按钮回调工具 id", () => {
    const props = renderToolbar();
    fireEvent.click(screen.getAllByRole("button", { pressed: false })[0]);
    expect(props.onToolChange).toHaveBeenCalledWith("select");
  });
});

// 「没有改动时放弃修改直接退出、不弹确认」随外壳迁到 viewer/MediaEditMode.test.tsx。
