import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../../../i18n";
import { useThemeStore } from "../../../../stores/themeStore";
import { LOW_GRAPHICS_LOCK } from "../../../../shared/theme/constants";
import { GeneralAppearancePage as GeneralTab } from "./GeneralTab";

vi.mock("../../../../platform/dialog", () => ({
  pickFilePaths: vi.fn(),
}));

vi.mock("../../../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: '"StablEdgeCustom", system-ui, sans-serif',
  importCustomFontFile: vi.fn(),
}));

const LOCKED_HINT = "没有检测到可用于桌面渲染的显卡，已固定使用低图形模式。";
const BACKDROP_LOCKED_HINT = "已固定使用低图形模式，窗口背景固定为纯色。";
const BACKDROP_PREF_HINT = "低图形模式已开启，窗口背景固定为纯色。关闭低图形模式后可调整。";

function resetLock() {
  useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
}

describe("通用设置里被锁定的低图形模式", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    resetLock();
    useThemeStore.setState({
      lowGraphics: false,
      backdropStyle: "clear",
      nativeBackdropDisabled: false,
    });
  });

  afterEach(resetLock);

  it("锁定时开关显示为开、不可操作，并说明原因", async () => {
    useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.LOCKED);
    render(<GeneralTab />);
    const toggle = screen.getByRole("switch", { name: "低图形模式" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toBeDisabled();
    expect(screen.getByText(LOCKED_HINT)).toBeInTheDocument();

    await userEvent.setup().click(toggle);
    expect(useThemeStore.getState().lowGraphics).toBe(false);
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("锁定时窗口背景与手动开启低图形一样固定纯色、置灰，提示换成锁定说明", () => {
    useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.LOCKED);
    render(<GeneralTab />);
    expect(screen.getByText(BACKDROP_LOCKED_HINT)).toBeInTheDocument();
    expect(screen.queryByText(BACKDROP_PREF_HINT)).not.toBeInTheDocument();
    expect(screen.getByText("纯色").closest("button")).toBeDisabled();
  });

  it("待定不算锁定：开关仍跟随用户偏好、可操作，不显示锁定说明", () => {
    useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.PENDING);
    render(<GeneralTab />);
    const toggle = screen.getByRole("switch", { name: "低图形模式" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).not.toBeDisabled();
    expect(screen.queryByText(LOCKED_HINT)).not.toBeInTheDocument();
  });
});
