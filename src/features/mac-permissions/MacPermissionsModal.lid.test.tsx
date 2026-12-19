import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { initI18n } from "../../i18n";
import { MAC_LID_TESTID } from "../mac-lid/constants";
import type { LidAwakeController } from "../mac-lid/useLidAwake";
import { UNSUPPORTED_LID_AWAKE_STATUS } from "../../platform/lidAwake";
import { useConfigStore } from "../../stores/configStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useIntroStore } from "../usage-intro/introStore";
import {
  MAC_PERMISSIONS_TESTID,
  PREF_KEY_MAC_LID_PROMPT_SETTLED,
  PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION,
} from "./constants";
import { MacPermissionsModal } from "./MacPermissionsModal";
import { useMacPermissionsWizard } from "./macPermissionsStore";
import type { MacPermissionsController } from "./useMacPermissions";

vi.mock("../../platform/os", () => ({ isMacOS: () => true }));
vi.mock("../../api/appInfo", () => ({
  getAppVersionInfo: () => Promise.resolve({ version: "0.4.5" }),
}));

const controller: MacPermissionsController = {
  notification: {
    authorization: "authorized",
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

const lid: LidAwakeController = {
  status: null,
  busy: false,
  error: null,
  update: vi.fn(() => Promise.resolve()),
  openLoginItems: vi.fn(() => Promise.resolve()),
  uninstall: vi.fn(() => Promise.resolve()),
};
vi.mock("../mac-lid/useLidAwake", () => ({ useLidAwake: () => lid }));

function classes(element: Element | null): string[] {
  return (element?.getAttribute("class") ?? "").split(/\s+/);
}

/** 保护清单 §47：授权向导第 2 步「合盖继续工作」。 */
describe("macOS 授权向导 · 合盖继续工作", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useMacPermissionsWizard.setState({ manualOpen: true });
    vi.mocked(lid.update).mockClear();
  });

  it("本机不支持（macOS 12）时向导保持单页", () => {
    lid.status = { ...UNSUPPORTED_LID_AWAKE_STATUS, unsupportedReason: "macos_version" };
    render(<MacPermissionsModal />);
    expect(screen.queryByTestId(MAC_LID_TESTID.NEXT)).toBeNull();
    expect(screen.queryByTestId(MAC_LID_TESTID.TEASER)).toBeNull();
  });

  it("支持时第 1 步带预告行，下一步进入第 2 步，开关下发 enabled", () => {
    lid.status = {
      ...UNSUPPORTED_LID_AWAKE_STATUS,
      supported: true,
      unsupportedReason: null,
      helper: "not_registered",
      state: "off",
      config: { enabled: false, batteryThreshold: 20, thermalGuard: true },
    };
    render(<MacPermissionsModal />);
    expect(screen.getByTestId(MAC_LID_TESTID.TEASER)).toBeTruthy();
    expect(screen.getByText("第 1 步，共 2 步")).toBeTruthy();

    fireEvent.click(screen.getByTestId(MAC_LID_TESTID.NEXT));
    const step = screen.getByTestId(MAC_LID_TESTID.STEP);
    // 与第 1 步一样锁住 flex 链，避免正文被外壳裁掉（§36 同类问题）。
    expect(classes(step)).toEqual(
      expect.arrayContaining(["flex", "flex-col", "flex-1", "min-h-0"]),
    );
    expect(screen.queryByTestId(MAC_PERMISSIONS_TESTID.MODAL)).toBeNull();
    expect(screen.getByText("第 2 步，共 2 步")).toBeTruthy();
    // 没打开时只有开关一行和一句提示，电量、过热两行不显示（12-17 用户定稿）。
    expect(screen.getByTestId(MAC_LID_TESTID.OFF_HINT)).toBeTruthy();
    expect(screen.queryByText("过热保护")).toBeNull();

    fireEvent.click(within(screen.getByTestId(MAC_LID_TESTID.TOGGLE)).getByRole("switch"));
    expect(lid.update).toHaveBeenCalledWith({ enabled: true });
  });
});

const SUPPORTED_OFF = {
  ...UNSUPPORTED_LID_AWAKE_STATUS,
  supported: true,
  unsupportedReason: null,
  helper: "not_registered",
  state: "off",
  config: { enabled: false, batteryThreshold: 20, thermalGuard: true },
} as const;

const ALL_GRANTED_PRIVACY = {
  accessibility: "granted",
  screen_recording: "granted",
  files: "granted",
  automation: "granted",
  full_disk_access: "not_granted",
  icloud_drive: "granted",
  photos: "unknown",
  calendar: "unknown",
  reminders: "unknown",
  contacts: "unknown",
  notes: "unknown",
  mail: "unknown",
  finder: "unknown",
  // 可选的麦克风（语音输入）没授权也不算缺权限，不改变「只弹合盖」的判断。
  microphone: "not_granted",
} as const;

/** 保护清单 §47：登录后权限都齐但合盖从没设置过时，单独弹合盖那一步（用户 11-17 定方案 A）。 */
describe("macOS 授权向导 · 登录后单独弹合盖", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useMacPermissionsWizard.setState({ manualOpen: false });
    useConfigStore.setState({ config: { setupCompleted: true } } as never);
    controller.privacy = ALL_GRANTED_PRIVACY;
    lid.status = { ...SUPPORTED_OFF };
    // 首次使用导览已判定且收起；导览还占着屏幕时不弹，见最后一条（§98）。
    useIntroStore.setState({ activated: true, active: false, layoutPromptPending: false });
  });

  function prefs(values: Record<string, string>) {
    useUiPreferences.setState({ loaded: true, values });
  }

  it("本版本已弹过的老用户：直接进合盖页，不显示步骤号，跳过后记下不再弹", async () => {
    prefs({ [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5" });
    render(<MacPermissionsModal />);
    expect(await screen.findByTestId(MAC_LID_TESTID.STEP)).toBeTruthy();
    expect(screen.queryByTestId(MAC_PERMISSIONS_TESTID.MODAL)).toBeNull();
    expect(screen.queryByText("第 2 步，共 2 步")).toBeNull();

    fireEvent.click(screen.getByTestId(MAC_LID_TESTID.SKIP));
    expect(screen.queryByTestId(MAC_LID_TESTID.STEP)).toBeNull();
    expect(useUiPreferences.getState().values[PREF_KEY_MAC_LID_PROMPT_SETTLED]).toBe("1");
  });

  it("升级后权限都齐：同样只弹合盖页，关掉后记下版本", async () => {
    prefs({ [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.4" });
    render(<MacPermissionsModal />);
    expect(await screen.findByTestId(MAC_LID_TESTID.STEP)).toBeTruthy();
    fireEvent.click(screen.getByTestId(MAC_LID_TESTID.DONE));
    const values = useUiPreferences.getState().values;
    expect(values[PREF_KEY_MAC_LID_PROMPT_SETTLED]).toBe("1");
    expect(values[PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]).toBe("0.4.5");
  });

  it("处理过合盖页、已开启或本机不支持时不弹", async () => {
    for (const [values, status] of [
      [
        {
          [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5",
          [PREF_KEY_MAC_LID_PROMPT_SETTLED]: "1",
        },
        SUPPORTED_OFF,
      ],
      [
        { [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5" },
        { ...SUPPORTED_OFF, config: { ...SUPPORTED_OFF.config, enabled: true } },
      ],
      [
        { [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5" },
        { ...UNSUPPORTED_LID_AWAKE_STATUS, unsupportedReason: "macos_version" },
      ],
    ] as const) {
      prefs({ ...values });
      lid.status = { ...status } as never;
      const { unmount } = render(<MacPermissionsModal />);
      // 等版本号 Promise 与门控 effect 都跑完（同样的等待在「该弹」的场景里足以弹出，见下一条）。
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(screen.queryByTestId(MAC_LID_TESTID.STEP)).toBeNull();
      expect(screen.queryByTestId(MAC_PERMISSIONS_TESTID.MODAL)).toBeNull();
      unmount();
    }
  });

  it("首次使用导览还在时不弹，导览收起后再弹（§98）", async () => {
    prefs({ [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5" });
    useIntroStore.setState({ activated: true, active: true });
    render(<MacPermissionsModal />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByTestId(MAC_LID_TESTID.STEP)).toBeNull();

    act(() => useIntroStore.setState({ active: false, layoutPromptPending: true }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByTestId(MAC_LID_TESTID.STEP)).toBeNull();

    act(() => useIntroStore.setState({ layoutPromptPending: false }));
    expect(await screen.findByTestId(MAC_LID_TESTID.STEP)).toBeTruthy();
  });

  it("同样的等待下，该弹时确实弹出（对照）", async () => {
    prefs({ [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5" });
    render(<MacPermissionsModal />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByTestId(MAC_LID_TESTID.STEP)).not.toBeNull();
  });

  it("开关已开但助手未被允许：还差一步一行 + 打开系统设置，「稍后再说」不算处理完，下次还弹", async () => {
    prefs({ [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5" });
    lid.status = {
      ...SUPPORTED_OFF,
      helper: "requires_approval",
      state: "needs_approval",
      config: { ...SUPPORTED_OFF.config, enabled: true },
    };
    vi.mocked(lid.openLoginItems).mockClear();
    const { unmount } = render(<MacPermissionsModal />);
    const callout = await screen.findByTestId(MAC_LID_TESTID.APPROVAL);
    expect(callout.textContent).toContain("允许在后台");
    fireEvent.click(screen.getByTestId(MAC_LID_TESTID.APPROVAL_OPEN));
    expect(lid.openLoginItems).toHaveBeenCalledTimes(1);

    const later = screen.getByTestId(MAC_LID_TESTID.DONE);
    expect(later.textContent).toBe("稍后再说");
    fireEvent.click(later);
    expect(screen.queryByTestId(MAC_LID_TESTID.STEP)).toBeNull();
    expect(useUiPreferences.getState().values[PREF_KEY_MAC_LID_PROMPT_SETTLED]).toBeUndefined();
    unmount();

    // 下次登录：仍然弹合盖那一页；这次点「跳过」才记为处理完。
    render(<MacPermissionsModal />);
    expect(await screen.findByTestId(MAC_LID_TESTID.APPROVAL)).toBeTruthy();
    fireEvent.click(screen.getByTestId(MAC_LID_TESTID.SKIP));
    expect(useUiPreferences.getState().values[PREF_KEY_MAC_LID_PROMPT_SETTLED]).toBe("1");
  });

  it("允许后变成已生效：主按钮恢复「完成」，提示块消失，点完成记为处理完", async () => {
    prefs({ [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.5" });
    lid.status = {
      ...SUPPORTED_OFF,
      helper: "requires_approval",
      state: "needs_approval",
      config: { ...SUPPORTED_OFF.config, enabled: true },
    };
    const { rerender } = render(<MacPermissionsModal />);
    expect(await screen.findByTestId(MAC_LID_TESTID.APPROVAL)).toBeTruthy();
    lid.status = { ...lid.status, helper: "enabled", state: "active" };
    rerender(<MacPermissionsModal />);
    expect(screen.queryByTestId(MAC_LID_TESTID.APPROVAL)).toBeNull();
    const done = screen.getByTestId(MAC_LID_TESTID.DONE);
    expect(done.textContent).toBe("完成");
    fireEvent.click(done);
    expect(useUiPreferences.getState().values[PREF_KEY_MAC_LID_PROMPT_SETTLED]).toBe("1");
  });

  it("缺权限时仍从第 1 步开始，并带步骤号", async () => {
    prefs({ [PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION]: "0.4.4" });
    controller.privacy = { ...ALL_GRANTED_PRIVACY, accessibility: "not_granted" };
    render(<MacPermissionsModal />);
    expect(await screen.findByTestId(MAC_PERMISSIONS_TESTID.MODAL)).toBeTruthy();
    expect(screen.getByText("第 1 步，共 2 步")).toBeTruthy();
  });
});
