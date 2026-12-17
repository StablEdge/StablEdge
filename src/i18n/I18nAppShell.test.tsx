import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nAppShell } from "./I18nAppShell";

const OPEN_WITH_TEST_ID = "open-with-host-stub";
const EDIT_MENU_TEST_ID = "edit-menu-stub";
const CHILD_TEST_ID = "shell-child";

const mocks = vi.hoisted(() => ({
  isPluginWindowShell: vi.fn(() => false),
}));

vi.mock("../platform/pluginWindows", () => ({
  isPluginWindowShell: () => mocks.isPluginWindowShell(),
}));

vi.mock("../features/open-with/OpenWithHost", () => ({
  OpenWithHost: () => <div data-testid="open-with-host-stub" />,
}));

vi.mock("../shared/ui/editMenu", () => ({
  GlobalEditContextMenu: () => <div data-testid="edit-menu-stub" />,
}));

vi.mock("../app/providers/ThemeBridge", () => ({
  ThemeBridge: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("../stores/uiPreferencesStore", () => {
  const state = {
    loaded: true,
    values: { "ui.locale": "zh-CN" },
    load: () => Promise.resolve(),
  };
  return {
    useUiPreferences: (selector: (s: typeof state) => unknown) => selector(state),
  };
});

async function renderShell() {
  render(
    <I18nAppShell>
      <div data-testid={CHILD_TEST_ID} />
    </I18nAppShell>,
  );
  await screen.findByTestId(CHILD_TEST_ID);
}

describe("I18nAppShell", () => {
  beforeEach(() => {
    mocks.isPluginWindowShell.mockReset();
    mocks.isPluginWindowShell.mockReturnValue(false);
  });

  it("主窗口挂载打开方式全局弹框与编辑菜单", async () => {
    await renderShell();
    expect(screen.getByTestId(OPEN_WITH_TEST_ID)).toBeTruthy();
    expect(screen.getByTestId(EDIT_MENU_TEST_ID)).toBeTruthy();
  });

  it("插件窗口不挂打开方式弹框（避免调用白名单外的 plugin_list），编辑菜单照常", async () => {
    mocks.isPluginWindowShell.mockReturnValue(true);
    await renderShell();
    expect(screen.queryByTestId(OPEN_WITH_TEST_ID)).toBeNull();
    expect(screen.getByTestId(EDIT_MENU_TEST_ID)).toBeTruthy();
  });
});
