/**
 * 检查更新之后的分流（U1）：强制更新和手动模式弹窗；自动更新开着时主窗口后台下载、
 * 其它窗口不动；已就绪的非强制更新不再打扰。
 * 放量（U2）：没轮到的设备自动检查后既不下载也不弹窗，强制更新不受限。
 * 只提示的版本：不后台下载，一律弹窗；没轮到放量时同样不打扰。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  requestPresent: vi.fn(),
  downloadInBackground: vi.fn(),
  dismiss: vi.fn(),
  forceUpdate: false,
  modalOpen: false,
  autoUpdate: true,
  mainWindow: true,
  inRollout: true,
  updateMode: "in_app",
}));

vi.mock("./updateStore", () => ({
  useUpdateStore: {
    getState: () => ({
      check: mocks.check,
      requestPresent: mocks.requestPresent,
      downloadInBackground: mocks.downloadInBackground,
      forceUpdate: mocks.forceUpdate,
      modalOpen: mocks.modalOpen,
      inRollout: mocks.inRollout,
      updateMode: mocks.updateMode,
    }),
  },
}));
vi.mock("./autoUpdatePreference", () => ({ isAutoUpdateEnabled: () => mocks.autoUpdate }));
vi.mock("./exitInstallRegistration", () => ({
  startExitInstallRegistration: () => () => undefined,
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => mocks.mainWindow }));
vi.mock("../../platform/updater", () => ({ isUpdaterEnabled: () => true }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../system-reminders", () => ({
  useSystemReminderStore: { getState: () => ({ dismiss: mocks.dismiss }) },
}));

import { UPDATE_MODE } from "../../api/updatePolicyConstants";
import {
  checkAndFollowUp,
  decideUpdateFollowUp,
  UPDATE_FOLLOW_UP,
  UPDATE_REMINDER_ID,
  type UpdateFollowUpInput,
} from "./useUpdateCheckScheduler";

const AVAILABLE: UpdateFollowUpInput = {
  status: "available",
  forceUpdate: false,
  modalOpen: false,
  autoUpdate: true,
  mainWindow: true,
  inRollout: true,
  notifyOnly: false,
};

/** 以「主窗口、自动更新开、发现非强制更新」为底，只改要测的那几项。 */
function decide(overrides: Partial<UpdateFollowUpInput> = {}) {
  return decideUpdateFollowUp({ ...AVAILABLE, ...overrides });
}

const INACTIVE_STATUSES = [
  "idle",
  "checking",
  "upToDate",
  "downloading",
  "installing",
  "error",
] as const;

describe("decideUpdateFollowUp", () => {
  it("自动更新开着的主窗口：后台下载", () => {
    expect(decide()).toBe(UPDATE_FOLLOW_UP.BACKGROUND_DOWNLOAD);
  });

  it("强制更新一律弹窗，不看开关和窗口", () => {
    expect(decide({ forceUpdate: true })).toBe(UPDATE_FOLLOW_UP.PRESENT);
    expect(decide({ forceUpdate: true, mainWindow: false })).toBe(UPDATE_FOLLOW_UP.PRESENT);
    expect(decide({ forceUpdate: true, autoUpdate: false })).toBe(UPDATE_FOLLOW_UP.PRESENT);
  });

  it("自动更新关掉：回到手动模式，弹窗", () => {
    expect(decide({ autoUpdate: false })).toBe(UPDATE_FOLLOW_UP.PRESENT);
    expect(decide({ autoUpdate: false, mainWindow: false })).toBe(UPDATE_FOLLOW_UP.PRESENT);
  });

  it("自动更新开着的其它窗口：不重复下载也不弹窗", () => {
    expect(decide({ mainWindow: false })).toBe(UPDATE_FOLLOW_UP.NONE);
  });

  it("弹窗已经开着：不在背后另起下载", () => {
    expect(decide({ modalOpen: true })).toBe(UPDATE_FOLLOW_UP.NONE);
  });

  it("没轮到放量：不下载也不弹窗，开关开着关着都一样", () => {
    expect(decide({ inRollout: false })).toBe(UPDATE_FOLLOW_UP.NONE);
    expect(decide({ inRollout: false, autoUpdate: false })).toBe(UPDATE_FOLLOW_UP.NONE);
    expect(decide({ inRollout: false, mainWindow: false })).toBe(UPDATE_FOLLOW_UP.NONE);
  });

  it("强制更新不看放量，没轮到也弹窗", () => {
    expect(decide({ inRollout: false, forceUpdate: true })).toBe(UPDATE_FOLLOW_UP.PRESENT);
    expect(decide({ status: "ready", inRollout: false, forceUpdate: true })).toBe(
      UPDATE_FOLLOW_UP.PRESENT,
    );
  });

  it("只提示的版本：不后台下载，开关开着关着、哪个窗口都弹窗", () => {
    expect(decide({ notifyOnly: true })).toBe(UPDATE_FOLLOW_UP.PRESENT);
    expect(decide({ notifyOnly: true, autoUpdate: false })).toBe(UPDATE_FOLLOW_UP.PRESENT);
    expect(decide({ notifyOnly: true, mainWindow: false })).toBe(UPDATE_FOLLOW_UP.PRESENT);
    expect(decide({ notifyOnly: true, modalOpen: true })).toBe(UPDATE_FOLLOW_UP.PRESENT);
  });

  it("只提示的版本没轮到放量：不弹窗", () => {
    expect(decide({ notifyOnly: true, inRollout: false })).toBe(UPDATE_FOLLOW_UP.NONE);
  });

  it("已就绪：非强制不打扰，强制才弹窗", () => {
    expect(decide({ status: "ready" })).toBe(UPDATE_FOLLOW_UP.NONE);
    expect(decide({ status: "ready", forceUpdate: true })).toBe(UPDATE_FOLLOW_UP.PRESENT);
  });

  it.each(INACTIVE_STATUSES)("状态为 %s 时什么都不做", (status) => {
    expect(decide({ status, forceUpdate: true })).toBe(UPDATE_FOLLOW_UP.NONE);
  });
});

describe("checkAndFollowUp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.forceUpdate = false;
    mocks.modalOpen = false;
    mocks.autoUpdate = true;
    mocks.mainWindow = true;
    mocks.inRollout = true;
    mocks.updateMode = UPDATE_MODE.IN_APP;
    mocks.check.mockResolvedValue("available");
  });

  it("自动更新开：后台下载，不弹窗", async () => {
    await checkAndFollowUp("startup");

    expect(mocks.check).toHaveBeenCalledWith("startup");
    expect(mocks.downloadInBackground).toHaveBeenCalledOnce();
    expect(mocks.requestPresent).not.toHaveBeenCalled();
    expect(mocks.dismiss).toHaveBeenCalledWith(UPDATE_REMINDER_ID);
  });

  it("自动更新关：弹窗，不下载", async () => {
    mocks.autoUpdate = false;

    await checkAndFollowUp("periodic");

    expect(mocks.requestPresent).toHaveBeenCalledOnce();
    expect(mocks.downloadInBackground).not.toHaveBeenCalled();
  });

  it("强制更新：弹窗，不后台下载", async () => {
    mocks.forceUpdate = true;

    await checkAndFollowUp("periodic");

    expect(mocks.requestPresent).toHaveBeenCalledOnce();
    expect(mocks.downloadInBackground).not.toHaveBeenCalled();
  });

  it("没轮到放量：既不弹窗也不下载", async () => {
    mocks.inRollout = false;

    await checkAndFollowUp("periodic");

    expect(mocks.requestPresent).not.toHaveBeenCalled();
    expect(mocks.downloadInBackground).not.toHaveBeenCalled();
  });

  it("没轮到放量但是强制更新：照样弹窗", async () => {
    mocks.inRollout = false;
    mocks.forceUpdate = true;

    await checkAndFollowUp("startup");

    expect(mocks.requestPresent).toHaveBeenCalledOnce();
    expect(mocks.downloadInBackground).not.toHaveBeenCalled();
  });

  it("只提示的版本：自动更新开着也只弹窗，不下载", async () => {
    mocks.updateMode = UPDATE_MODE.NOTIFY;

    await checkAndFollowUp("startup");

    expect(mocks.requestPresent).toHaveBeenCalledOnce();
    expect(mocks.downloadInBackground).not.toHaveBeenCalled();
  });

  it("只提示的版本没轮到放量：既不弹窗也不下载", async () => {
    mocks.updateMode = UPDATE_MODE.NOTIFY;
    mocks.inRollout = false;

    await checkAndFollowUp("periodic");

    expect(mocks.requestPresent).not.toHaveBeenCalled();
    expect(mocks.downloadInBackground).not.toHaveBeenCalled();
  });

  it("没有更新：既不弹窗也不下载", async () => {
    mocks.check.mockResolvedValue("upToDate");

    await checkAndFollowUp("periodic");

    expect(mocks.requestPresent).not.toHaveBeenCalled();
    expect(mocks.downloadInBackground).not.toHaveBeenCalled();
  });
});
