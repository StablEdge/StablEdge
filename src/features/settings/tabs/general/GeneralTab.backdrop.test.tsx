import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { initI18n } from "../../../../i18n";
import { useThemeStore } from "../../../../stores/themeStore";
import { SETTINGS_SEARCH_SECTIONS } from "../../../conversation-search/settingsSearchIndex";
import { GeneralAppearancePage as GeneralTab } from "./GeneralTab";

vi.mock("../../../../platform/dialog", () => ({
  pickFilePaths: vi.fn(),
}));

vi.mock("../../../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: '"StablEdgeCustom", system-ui, sans-serif',
  importCustomFontFile: vi.fn(),
}));

const LOW_GRAPHICS_HINT = "低图形模式已开启，窗口背景固定为纯色。关闭低图形模式后可调整。";

describe("通用设置里的窗口背景", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useThemeStore.setState({
      lowGraphics: false,
      backdropStyle: "soft",
      nativeBackdropDisabled: false,
    });
  });

  it("Windows 上显示，默认弱透明，可用", () => {
    render(<GeneralTab />);
    expect(screen.getByText("窗口背景")).toBeInTheDocument();
    expect(screen.getByText("弱透明")).toBeInTheDocument();
    expect(screen.queryByText(LOW_GRAPHICS_HINT)).not.toBeInTheDocument();
  });

  it("低图形模式开启时固定显示纯色、置灰并说明原因", () => {
    useThemeStore.setState({ lowGraphics: true, backdropStyle: "clear" });
    render(<GeneralTab />);
    expect(screen.getByText(LOW_GRAPHICS_HINT)).toBeInTheDocument();
    expect(screen.getByText("纯色").closest("button")).toBeDisabled();
  });

  it("宿主关闭背板（Win10 专版）时隐藏这一项", () => {
    useThemeStore.setState({ nativeBackdropDisabled: true });
    render(<GeneralTab />);
    expect(screen.queryByText("窗口背景")).not.toBeInTheDocument();
  });

  it("设置搜索能搜到这一项", () => {
    expect(SETTINGS_SEARCH_SECTIONS["general.appearance"]).toContain("general.backdrop.title");
  });
});
