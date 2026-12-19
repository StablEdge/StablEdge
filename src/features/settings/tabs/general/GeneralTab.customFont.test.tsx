import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../../../i18n";
import { pickFilePaths } from "../../../../platform/dialog";
import { importCustomFontFile } from "../../../../shared/theme/customFont";
import { useCustomFontStore } from "../../../../stores/customFontStore";
import { useThemeStore } from "../../../../stores/themeStore";
import { GeneralAppearancePage as GeneralTab } from "./GeneralTab";

// 字体列表按宿主系统取（Linux 上不列微软雅黑），这里显式切换，在哪个系统上跑都查同一份。
const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

vi.mock("../../../../platform/dialog", () => ({
  pickFilePaths: vi.fn(),
}));

vi.mock("../../../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: '"StablEdgeCustom", system-ui, sans-serif',
  importCustomFontFile: vi.fn(),
}));

describe("通用设置里的自定义字体家族", () => {
  beforeEach(async () => {
    host.linux = false;
    await initI18n("zh-CN");
    vi.mocked(pickFilePaths).mockReset();
    vi.mocked(importCustomFontFile).mockReset();
    // 对话字体的「系统默认」与全局字体的「系统默认」同名；这里只测全局字体那一行。
    useThemeStore.setState({ fontFamily: "system", chatFontFamily: "sans" });
    useCustomFontStore.setState({ active: false, label: "" });
  });

  it("没导入过时列表只有预设字体，每项用自己的字形", async () => {
    render(<GeneralTab />);
    expect(screen.getByRole("button", { name: "添加字体文件" })).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "系统默认" }));
    expect(screen.queryByRole("option", { name: /自定义/ })).toBeNull();
    const yahei = screen.getByRole("option", { name: "微软雅黑" });
    expect(within(yahei).getByText("微软雅黑")).toHaveStyle({
      fontFamily: "'Microsoft YaHei', sans-serif",
    });
  });

  it("导入后列表里多一项字体家族，名字后面带自定义类型标记", async () => {
    vi.mocked(pickFilePaths).mockResolvedValue(["D:\\Fonts\\霞鹜文楷.ttf"]);
    vi.mocked(importCustomFontFile).mockResolvedValue("霞鹜文楷");
    render(<GeneralTab />);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加字体文件" }));

    expect(importCustomFontFile).toHaveBeenCalledWith(["D:\\Fonts\\霞鹜文楷.ttf"]);
    expect(useCustomFontStore.getState()).toMatchObject({ active: true, label: "霞鹜文楷" });

    const trigger = screen.getByRole("button", { name: "霞鹜文楷自定义" });
    await user.click(trigger);
    const custom = screen.getByRole("option", { name: "霞鹜文楷自定义" });
    expect(within(custom).getByText("霞鹜文楷")).toHaveStyle({
      fontFamily: '"StablEdgeCustom", system-ui, sans-serif',
    });
    expect(within(custom).getByText("自定义")).toBeTruthy();
    expect(screen.getAllByRole("option", { name: /自定义/ })).toHaveLength(1);

    await user.click(screen.getByRole("option", { name: "微软雅黑" }));
    expect(useThemeStore.getState().fontFamily).toBe("yahei");
    expect(useCustomFontStore.getState()).toMatchObject({ active: false, label: "霞鹜文楷" });

    await user.click(screen.getByRole("button", { name: "微软雅黑" }));
    await user.click(screen.getByRole("option", { name: "霞鹜文楷自定义" }));
    expect(useCustomFontStore.getState().active).toBe(true);
  });

  it("Linux：列表里没有微软雅黑；存着微软雅黑时下拉照旧显示它的名字，改选后就不再列", async () => {
    host.linux = true;
    const user = userEvent.setup();
    const { unmount } = render(<GeneralTab />);
    await user.click(screen.getByRole("button", { name: "系统默认" }));
    expect(screen.queryByRole("option", { name: "微软雅黑" })).toBeNull();
    unmount();

    useThemeStore.setState({ fontFamily: "yahei" });
    render(<GeneralTab />);
    await user.click(screen.getByRole("button", { name: "微软雅黑" }));
    await user.click(screen.getByRole("option", { name: "系统默认" }));
    expect(useThemeStore.getState().fontFamily).toBe("system");
    await user.click(screen.getByRole("button", { name: "系统默认" }));
    expect(screen.queryByRole("option", { name: "微软雅黑" })).toBeNull();
  });
});
