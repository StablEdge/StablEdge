import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { initI18n } from "../../../../i18n";
import { useThemeStore } from "../../../../stores/themeStore";
import { SETTINGS_SEARCH_SECTIONS } from "../../../conversation-search/settingsSearchIndex";
import { GeneralAppearancePage } from "./GeneralTab";

vi.mock("../../../../platform/dialog", () => ({
  pickFilePaths: vi.fn(),
}));

vi.mock("../../../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: '"StablEdgeCustom", system-ui, sans-serif',
  importCustomFontFile: vi.fn(),
}));

describe("通用 › 语言与外观 › 字体大小", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useThemeStore.setState({ fontSize: "md" });
  });

  it("是 10 档分段滑条，默认第 4 档，刻度下标「默认」，不写 px", () => {
    const { container } = render(<GeneralAppearancePage />);
    const slider = screen.getByRole("slider", { name: "字体大小" });
    expect(slider).toHaveAttribute("aria-valuemax", "9");
    expect(slider).toHaveAttribute("aria-valuenow", "3");
    expect(slider).toHaveAttribute("aria-valuetext", "第 4 档 · 默认");
    expect(container.querySelectorAll("[data-slider-node]")).toHaveLength(10);
    expect(container.querySelector('[data-slider-mark="3"]')?.textContent).toBe("默认");
    expect(screen.getByTestId("settings-slider-value").textContent).toBe("第 4 档 · 默认");
    expect(screen.getByRole("img", { name: "小字号" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "大字号" })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\d+px/);
  });

  it("按键立即写进 themeStore.fontSize", () => {
    render(<GeneralAppearancePage />);
    const slider = screen.getByRole("slider", { name: "字体大小" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(useThemeStore.getState().fontSize).toBe("lg");
    fireEvent.keyDown(slider, { key: "End" });
    expect(useThemeStore.getState().fontSize).toBe("5xl");
    expect(screen.getByTestId("settings-slider-value").textContent).toBe("第 10 档");
    fireEvent.keyDown(slider, { key: "PageDown" });
    expect(useThemeStore.getState().fontSize).toBe("2xl");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(useThemeStore.getState().fontSize).toBe("xs");
  });

  it("拖动：途中只预览（行右侧文字跟着变、store 不变），松手才写进 store", () => {
    render(<GeneralAppearancePage />);
    const slider = screen.getByRole("slider", { name: "字体大小" });
    const track = slider.firstElementChild as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, width: 900 }) as DOMRect;
    let captured = false;
    slider.setPointerCapture = () => {
      captured = true;
    };
    slider.hasPointerCapture = () => captured;
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 400 });
    expect(useThemeStore.getState().fontSize).toBe("md");
    expect(screen.getByTestId("settings-slider-value").textContent).toBe("第 5 档");
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 700 });
    expect(useThemeStore.getState().fontSize).toBe("md");
    expect(slider).toHaveAttribute("aria-valuetext", "第 8 档");
    // 拖动中手柄上方有气泡：示例文字用目标档（第 8 档 = 3xl，19px）的字号，旁边写档位。
    const bubble = document.querySelector("[data-slider-bubble]");
    expect(bubble?.textContent).toContain("Aa 字号示例");
    expect(bubble?.textContent).toContain("第 8 档");
    expect(document.querySelector("[data-font-size-sample]")).toHaveStyle({ fontSize: "19px" });
    fireEvent.pointerUp(slider, { pointerId: 1 });
    expect(useThemeStore.getState().fontSize).toBe("3xl");
    expect(document.querySelector('[data-slider-bubble="shown"]')).toBeNull();
  });

  it("点刻度跳到那一档", () => {
    const { container } = render(<GeneralAppearancePage />);
    fireEvent.click(container.querySelectorAll("[data-slider-node]")[8]);
    expect(useThemeStore.getState().fontSize).toBe("4xl");
  });

  it("设置搜索仍能搜到「字体大小」", () => {
    expect(SETTINGS_SEARCH_SECTIONS["general.appearance"]).toContain("general.font.sizeLabel");
  });
});
