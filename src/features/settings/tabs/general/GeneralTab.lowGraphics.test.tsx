import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../../../i18n";
import { useThemeStore } from "../../../../stores/themeStore";
import { LOW_GRAPHICS_ATTR } from "../../../../shared/theme/constants";
import { SETTINGS_SEARCH_SECTIONS } from "../../../conversation-search/settingsSearchIndex";
import { GeneralAppearancePage as GeneralTab } from "./GeneralTab";

vi.mock("../../../../platform/dialog", () => ({
  pickFilePaths: vi.fn(),
}));

vi.mock("../../../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: '"StablEdgeCustom", system-ui, sans-serif',
  importCustomFontFile: vi.fn(),
}));

describe("通用设置里的低图形模式开关", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useThemeStore.getState().setLowGraphics(false);
  });

  it("默认关闭，点一下开启并给根节点挂上标记，再点关闭", async () => {
    render(<GeneralTab />);
    const toggle = screen.getByRole("switch", { name: "低图形模式" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    const user = userEvent.setup();
    await user.click(toggle);
    expect(useThemeStore.getState().lowGraphics).toBe(true);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(true);

    await user.click(toggle);
    expect(useThemeStore.getState().lowGraphics).toBe(false);
    expect(document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(false);
  });

  it("设置搜索能搜到这一项", () => {
    expect(SETTINGS_SEARCH_SECTIONS["general.appearance"]).toContain("general.lowGraphics.title");
  });
});
