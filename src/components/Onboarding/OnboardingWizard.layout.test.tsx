import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";

vi.mock("../chrome/CustomTitlebar", () => ({
  CustomTitlebar: () => <div data-testid="titlebar" />,
}));

vi.mock("../../stores/tapDataStore", () => ({
  useTapDataStore: { getState: () => ({ load: vi.fn(), registerProfile: vi.fn() }) },
}));

import { useConfigStore } from "../../stores/configStore";
import type { UserConfig } from "../../stores/configWire";
import {
  ONBOARDING_FOOTER_TEST_ID,
  ONBOARDING_ROOT_TEST_ID,
  ONBOARDING_SCROLL_TEST_ID,
  OnboardingWizard,
} from "./OnboardingWizard";

// 已删除的 onboarding:scope.fullWarning 原文片段（zh-CN）。
const REMOVED_WARNING_FRAGMENT = /始终受到保护/;
const FULL_SCOPE_CARD_NAME = /全局模式/;

function stubStore() {
  const saveConfig = vi.fn(() => Promise.resolve());
  useConfigStore.setState({
    config: {
      knowledgeBasePath: "C:\\data\\KnowledgeBase",
      knowledgeBaseExternal: false,
      legacySharedKbPath: "C:\\Users\\demo\\StablEdge\\KnowledgeBase",
      legacySharedKbPresent: false,
      accessScope: "restricted",
      setupCompleted: false,
    } as UserConfig,
    saveConfig,
  } as never);
}

function classesOf(el: HTMLElement): string[] {
  return el.className.split(/\s+/).filter(Boolean);
}

describe("OnboardingWizard 布局", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    stubStore();
  });

  it("第 2 步选全局模式后不再出现警告框，下一步仍可点", async () => {
    render(<OnboardingWizard />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId("onboarding-next"));

    await user.click(screen.getByRole("button", { name: FULL_SCOPE_CARD_NAME }));

    expect(screen.queryByText(REMOVED_WARNING_FRAGMENT)).toBeNull();
    const next = screen.getByTestId("onboarding-next");
    expect(next).toBeEnabled();
    await user.click(next);
    // mac 分支：第 3 步是通知授权（StepNotification，保护清单 §51），再下一步才到确认页。
    await user.click(screen.getByTestId("onboarding-next"));
    expect(screen.getByTestId("onboarding-finish")).toBeInTheDocument();
  });

  it("按钮行在滚动区外，滚动区可收缩可滚动，外层固定视口高度", () => {
    render(<OnboardingWizard />);
    const root = screen.getByTestId(ONBOARDING_ROOT_TEST_ID);
    const scroll = screen.getByTestId(ONBOARDING_SCROLL_TEST_ID);
    const footer = screen.getByTestId(ONBOARDING_FOOTER_TEST_ID);

    expect(classesOf(root)).toEqual(expect.arrayContaining(["h-screen", "overflow-hidden"]));
    expect(classesOf(root)).not.toContain("min-h-screen");
    expect(classesOf(scroll)).toEqual(
      expect.arrayContaining(["min-h-0", "flex-1", "overflow-y-auto"]),
    );
    expect(classesOf(scroll)).not.toContain("justify-center");

    expect(scroll.parentElement).toBe(root);
    expect(footer.parentElement).toBe(root);
    expect(scroll.contains(footer)).toBe(false);
    expect(footer.contains(screen.getByTestId("onboarding-next"))).toBe(true);
    expect(scroll.contains(screen.getByTestId("onboarding-next"))).toBe(false);
  });

  it("报错框留在滚动区里", async () => {
    render(<OnboardingWizard />);
    const user = userEvent.setup();
    const input = screen.getByTestId("onboarding-kb-path");
    await user.clear(input);
    await user.type(input, "C:\\Users\\demo");
    // mac 分支多一步通知授权（§51）：路径 → 范围 → 通知 → 确认。
    await user.click(screen.getByTestId("onboarding-next"));
    await user.click(screen.getByTestId("onboarding-next"));
    await user.click(screen.getByTestId("onboarding-next"));
    await user.click(screen.getByTestId("onboarding-finish"));

    const error = await screen.findByText(/是旧版所有账号共用的知识库目录/);
    expect(screen.getByTestId(ONBOARDING_SCROLL_TEST_ID).contains(error)).toBe(true);
    expect(screen.getByTestId(ONBOARDING_FOOTER_TEST_ID).contains(error)).toBe(false);
  });
});
