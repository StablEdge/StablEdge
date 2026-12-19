import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { initI18n } from "../../i18n";
import type { SystemPrivacyKind, SystemPrivacyStatus } from "../../platform/systemPrivacy";
import { MAC_PERMISSIONS_TESTID } from "./constants";
import { MacPermissionsModal } from "./MacPermissionsModal";
import { useMacPermissionsWizard } from "./macPermissionsStore";
import type { MacPermissionsController } from "./useMacPermissions";

vi.mock("../../platform/os", () => ({ isMacOS: () => true }));
vi.mock("../../api/appInfo", () => ({
  getAppVersionInfo: () => Promise.resolve({ version: "0.4.5" }),
}));

const ALL_GRANTED: SystemPrivacyStatus = {
  accessibility: "granted",
  screen_recording: "granted",
  files: "granted",
  automation: "granted",
  full_disk_access: "granted",
  icloud_drive: "granted",
  photos: "granted",
  calendar: "granted",
  reminders: "granted",
  contacts: "granted",
  notes: "granted",
  mail: "granted",
  finder: "granted",
  microphone: "not_granted",
};

const controller: MacPermissionsController = {
  notification: {
    authorization: "authorized",
    request: vi.fn(),
    openSettings: vi.fn(),
  } as unknown as MacPermissionsController["notification"],
  privacy: ALL_GRANTED,
  requested: new Set(),
  busy: null,
  request: vi.fn(() => Promise.resolve()),
  openSettings: vi.fn(() => Promise.resolve()),
  requestAll: vi.fn(),
  requestApps: vi.fn(),
  refresh: vi.fn(),
};
vi.mock("./useMacPermissions", () => ({ useMacPermissions: () => controller }));

const ROW = MAC_PERMISSIONS_TESTID.row("microphone");
const ACTION = MAC_PERMISSIONS_TESTID.action("microphone");

/** 语音输入的麦克风授权（mac 分支，可选项）：出现在向导里，但不算缺权限、不进一键授权。 */
describe("macOS 授权向导 · 麦克风", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useMacPermissionsWizard.setState({ manualOpen: true });
    controller.privacy = ALL_GRANTED;
    controller.requested = new Set<SystemPrivacyKind>();
    vi.mocked(controller.request).mockClear();
    vi.mocked(controller.openSettings).mockClear();
  });

  it("未授权时显示为可选项，点「请求授权」请求麦克风", () => {
    render(<MacPermissionsModal />);
    const row = screen.getByTestId(ROW);
    expect(row.getAttribute("data-state")).toBe("not_granted");
    expect(row.textContent).toContain("麦克风");
    expect(row.textContent).toContain("推荐开启");
    const action = screen.getByTestId(ACTION);
    expect(action.textContent).toContain("请求授权");
    fireEvent.click(action);
    expect(controller.request).toHaveBeenCalledWith("microphone");
  });

  it("请求过一次后改为打开系统设置", () => {
    controller.requested = new Set<SystemPrivacyKind>(["microphone"]);
    render(<MacPermissionsModal />);
    const action = screen.getByTestId(ACTION);
    expect(action.textContent).toContain("打开系统设置");
    fireEvent.click(action);
    expect(controller.openSettings).toHaveBeenCalledWith("microphone");
    expect(controller.request).not.toHaveBeenCalled();
  });

  it("已授权时不给操作按钮", () => {
    controller.privacy = { ...ALL_GRANTED, microphone: "granted" };
    render(<MacPermissionsModal />);
    expect(screen.getByTestId(ROW).getAttribute("data-state")).toBe("granted");
    expect(screen.queryByTestId(ACTION)).toBeNull();
  });

  it("只差麦克风时不算缺权限：不显示「一键授权」", () => {
    render(<MacPermissionsModal />);
    expect(screen.queryByTestId(MAC_PERMISSIONS_TESTID.GRANT_ALL)).toBeNull();
  });
});
