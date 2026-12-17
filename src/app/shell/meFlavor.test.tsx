/**
 * StablEdge Me 形态（`VITE_STABLEDGE_FLAVOR=me`）的前端裁剪（总对齐稿 v0.3 §9）：
 * 不探活、不出登录页、团队页隐藏。能力位是模块求值时的常量，所以每个用例重置模块后动态导入。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const initialize = vi.fn();
const tryRestoreSession = vi.fn();

vi.mock("../../api/client", () => ({
  apiClient: { isReady: false, initialize: () => initialize() },
}));

vi.mock("../../stores/authStore", () => ({
  useAuthStore: { getState: () => ({ tryRestoreSession }) },
}));

describe("StablEdge Me 形态", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    initialize.mockReset();
    tryRestoreSession.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("能力位：没有账号登录、UB 与 DAB，开本地核心与本地用量", async () => {
    const { BUILD_CAPS, DISPLAY_NAME, IS_ME_BUILD } = await import("../../platform/buildFlavor");
    expect(IS_ME_BUILD).toBe(true);
    expect(DISPLAY_NAME).toBe("StablEdge Me");
    expect(BUILD_CAPS).toEqual({
      ACCOUNT_LOGIN: false,
      UB_SERVICES: false,
      DAB_GATEWAY: false,
      LOCAL_MODEL_CORE: true,
      LOCAL_USAGE_LEDGER: true,
      MOBILE_RELAY: true,
      MOBILE_DEFAULT_ON: true,
      MOBILE_DIRECT_APNS: false,
      TUI_BRIDGE: false,
      AGENT_TEAM: false,
      PLUGIN_INLINE_GRANT: true,
    });
  });

  it("不探活：直接就绪，不初始化 apiClient、不恢复会话，重试也不触发", async () => {
    const { useServerReadiness } = await import("./useServerReadiness");
    const { result } = renderHook(() => useServerReadiness(null));
    await act(async () => {});
    expect(result.current.serverReady).toBe(true);
    expect(result.current.serverError).toBe(false);
    act(() => result.current.retry());
    await act(async () => {});
    expect(result.current.serverReady).toBe(true);
    expect(initialize).not.toHaveBeenCalled();
    expect(tryRestoreSession).not.toHaveBeenCalled();
  });

  it("主壳恒视为已登录，云盘链接不识别", async () => {
    const { selectShellAuthenticated } = await import("../../stores/shellAuth");
    const { isCloudLinkHref } =
      await import("../../features/knowledge-base/cloud-link/parseCloudLink");
    const signedOut = { isAuthenticated: false, passwordChangeMode: null };
    expect(selectShellAuthenticated(signedOut as never)).toBe(true);
    expect(isCloudLinkHref("stabledge-cloud://object/abc")).toBe(false);
  });

  it("隐藏的设置页清单（快照）", async () => {
    const { isTeamOnlyHidden } = await import("../../features/settings/edition");
    const { hostHasPage } = await import("../../features/settings/hostPages");
    const { SETTINGS_PAGE_IDS, visibleSettingsPages } =
      await import("../../features/settings/navigation");
    expect(isTeamOnlyHidden()).toBe(true);
    const visible = new Set(visibleSettingsPages(isTeamOnlyHidden()).map((page) => page.id));
    // 本系统本来就没有的页（hostPages：Windows 没有沙箱状态、Linux 没有沙盒联网）不算形态裁掉的。
    const hiddenByFlavor = SETTINGS_PAGE_IDS.filter((id) => hostHasPage(id) && !visible.has(id));
    expect(hiddenByFlavor).toEqual(["connect.intake", "connect.sync"]);
  });
});

describe("团队版（不注入形态）", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("能力位与 domode 行为一致：登录、UB、DAB 都开，不隐藏团队页", async () => {
    const { BUILD_CAPS, IS_ME_BUILD } = await import("../../platform/buildFlavor");
    const { isTeamOnlyHidden } = await import("../../features/settings/edition");
    expect(IS_ME_BUILD).toBe(false);
    expect(BUILD_CAPS.ACCOUNT_LOGIN && BUILD_CAPS.UB_SERVICES && BUILD_CAPS.DAB_GATEWAY).toBe(true);
    expect(BUILD_CAPS.LOCAL_MODEL_CORE).toBe(false);
    expect(isTeamOnlyHidden()).toBe(false);
  });
});
