import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { initI18n } from "../../i18n";
import { MAC_PERMISSIONS_TESTID } from "./constants";
import { MacPermissionsModal } from "./MacPermissionsModal";
import { useMacPermissionsWizard } from "./macPermissionsStore";
import type { MacPermissionsController } from "./useMacPermissions";

vi.mock("../../platform/os", () => ({ isMacOS: () => true }));
vi.mock("../../api/appInfo", () => ({
  getAppVersionInfo: () => Promise.resolve({ version: "0.4.5" }),
}));

const controller: MacPermissionsController = {
  notification: {
    authorization: "not_determined",
    request: vi.fn(),
    openSettings: vi.fn(),
  } as unknown as MacPermissionsController["notification"],
  privacy: null,
  requested: new Set(),
  busy: null,
  request: vi.fn(),
  openSettings: vi.fn(),
  requestAll: vi.fn(),
  requestApps: vi.fn(),
  refresh: vi.fn(),
};
vi.mock("./useMacPermissions", () => ({ useMacPermissions: () => controller }));

function classes(element: Element | null): string[] {
  return (element?.getAttribute("class") ?? "").split(/\s+/);
}

/**
 * 回归：包裹层曾是普通块级 div，AppModalBody 的 `flex-1 min-h-0 overflow-auto` 不生效，
 * 内容被外壳 overflow-hidden 裁掉，窗口全屏也点不到下面的行（用户反馈，mac 分支 §36）。
 * jsdom 不算布局，这里锁住 flex 链：外壳纵向 flex → 包裹层可收缩的纵向 flex → 正文可滚动。
 */
describe("macOS 授权向导弹窗布局", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useMacPermissionsWizard.setState({ manualOpen: true });
  });

  it("正文区在内容超高时可以滚动", () => {
    render(<MacPermissionsModal />);
    const wrapper = screen.getByTestId(MAC_PERMISSIONS_TESTID.MODAL);
    const surface = wrapper.parentElement;

    expect(classes(surface)).toEqual(
      expect.arrayContaining(["flex", "flex-col", "overflow-hidden"]),
    );
    expect(classes(wrapper)).toEqual(
      expect.arrayContaining(["flex", "flex-col", "flex-1", "min-h-0"]),
    );

    const body = Array.from(wrapper.children).find((child) =>
      classes(child).includes("overflow-auto"),
    );
    expect(body).toBeDefined();
    expect(classes(body ?? null)).toEqual(expect.arrayContaining(["flex-1", "min-h-0"]));
    expect(
      body?.querySelector(`[data-testid="${MAC_PERMISSIONS_TESTID.row("automation")}"]`),
    ).not.toBeNull();
  });
});
