/**
 * 顶部栏「模型」按钮与引导页「接入模型」一步（用户 12-12 定）：只在 Me 形态出现。
 * 能力位是模块求值时的常量，所以每个用例重置模块后按形态动态导入。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openSettingsPage = vi.fn();

vi.mock("../settings/ui/settingsPageNav", () => ({
  openSettingsPage: (page: string) => openSettingsPage(page),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

async function loadButton(flavor: "me" | "team") {
  vi.resetModules();
  if (flavor === "me") vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
  const button = await import("./MeModelTitlebarButton");
  const { useModelStore } = await import("../../stores/modelStore");
  const { ME_MODEL_SETTINGS_PAGE } = await import("./meErrorText");
  return { ...button, useModelStore, ME_MODEL_SETTINGS_PAGE };
}

describe("顶部栏「模型」按钮", () => {
  beforeEach(() => openSettingsPage.mockReset());
  afterEach(() => vi.unstubAllEnvs());

  it("团队版不渲染", async () => {
    const { MeModelTitlebarButton, ME_MODEL_TITLEBAR_BUTTON_TEST_ID } = await loadButton("team");
    render(<MeModelTitlebarButton />);
    expect(screen.queryByTestId(ME_MODEL_TITLEBAR_BUTTON_TEST_ID)).toBeNull();
  });

  it("Me：点一下打开设置 › 模型；目录为空时亮提示点", async () => {
    const mod = await loadButton("me");
    mod.useModelStore.setState({ models: [], loading: false });
    render(<mod.MeModelTitlebarButton />);
    expect(screen.getByTestId(mod.ME_MODEL_TITLEBAR_DOT_TEST_ID)).toBeTruthy();
    // 标题栏按下鼠标会拖窗口，按钮不标记就收不到点击（P-017#1）。
    const button = screen.getByTestId(mod.ME_MODEL_TITLEBAR_BUTTON_TEST_ID);
    expect(button.closest("[data-window-control='true']")).toBe(button);
    fireEvent.click(button);
    expect(openSettingsPage).toHaveBeenCalledWith(mod.ME_MODEL_SETTINGS_PAGE);
  });

  it("Me：目录在读或已有模型时不亮提示点", async () => {
    const mod = await loadButton("me");
    mod.useModelStore.setState({ models: [], loading: true });
    const { unmount } = render(<mod.MeModelTitlebarButton />);
    expect(screen.queryByTestId(mod.ME_MODEL_TITLEBAR_DOT_TEST_ID)).toBeNull();
    unmount();
    mod.useModelStore.setState({ models: [{ id: "m" } as never], loading: false });
    render(<mod.MeModelTitlebarButton />);
    expect(screen.queryByTestId(mod.ME_MODEL_TITLEBAR_DOT_TEST_ID)).toBeNull();
  });
});

describe("引导页步骤", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("Me 在访问范围和确认之间多一步「接入模型」；团队版不变", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    const me = await import("../../components/Onboarding/onboardingSteps");
    // mac 分支在「访问范围」后多一步「系统通知授权」（保护清单 §36）。
    expect(me.ONBOARDING_STEPS).toEqual(["paths", "scope", "notification", "model", "confirm"]);
    vi.unstubAllEnvs();
    vi.resetModules();
    const team = await import("../../components/Onboarding/onboardingSteps");
    expect(team.ONBOARDING_STEPS).toEqual(["paths", "scope", "notification", "confirm"]);
  });
});
