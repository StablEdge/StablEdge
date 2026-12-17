/**
 * 策略里的两项按版本配置怎么落到本机（U2）：先按策略算好，只在策略版本和要处理的版本一致时采用；
 * 放量按设备 id 计算，不限 / 全停不读设备 id，读不到设备 id 按没轮到处理。
 * 只提示的版本：版本号从策略里取。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const warnMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/log", () => ({ logger: { warn: warnMock } }));

import type { UpdatePolicy } from "../../api/updatePolicy";
import {
  ROLLOUT_PERCENT_FULL,
  ROLLOUT_PERCENT_NONE,
  UPDATE_DOWNLOAD_PAGE_URL,
  UPDATE_MODE,
} from "../../api/updatePolicyConstants";
import { CMD } from "../../platform/commands";
import {
  deliveryForVersion,
  NO_UPDATE_DELIVERY,
  notifyOnlyVersion,
  resolvePolicyDelivery,
} from "./deviceRollout";

const VERSION = "0.4.5";
const OTHER_VERSION = "0.4.6";
const DEVICE_ID = "device-a";
/** `rollout.test.ts` 里和服务端对过的对照值：("device-a", "0.4.5") 落在 7 号桶。 */
const DEVICE_BUCKET = 7;

function policy(overrides: Partial<UpdatePolicy> = {}): UpdatePolicy {
  return {
    updateAvailable: true,
    latestVersion: VERSION,
    forceUpdate: false,
    releaseNotes: null,
    releaseImages: [],
    silentInstall: true,
    rolloutPercent: ROLLOUT_PERCENT_FULL,
    updateMode: UPDATE_MODE.IN_APP,
    downloadPageUrl: UPDATE_DOWNLOAD_PAGE_URL,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  invokeCmdMock.mockResolvedValue(DEVICE_ID);
});

describe("resolvePolicyDelivery", () => {
  it("采用策略里的两项，带上策略说的版本号", async () => {
    await expect(resolvePolicyDelivery(policy())).resolves.toEqual({
      version: VERSION,
      silentInstall: true,
      inRollout: true,
    });
    await expect(resolvePolicyDelivery(policy({ silentInstall: false }))).resolves.toEqual({
      version: VERSION,
      silentInstall: false,
      inRollout: true,
    });
  });

  it.each([
    ["策略没读到", null],
    ["策略没带版本号", policy({ latestVersion: null, rolloutPercent: DEVICE_BUCKET })],
    ["策略说没有更新", policy({ updateAvailable: false, rolloutPercent: DEVICE_BUCKET })],
  ])("%s：没有可用的配置，也不读设备 id", async (_name, input) => {
    await expect(resolvePolicyDelivery(input)).resolves.toBeNull();
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("不限放量和全停都不读设备 id", async () => {
    await expect(
      resolvePolicyDelivery(policy({ rolloutPercent: ROLLOUT_PERCENT_FULL })),
    ).resolves.toMatchObject({ inRollout: true });
    await expect(
      resolvePolicyDelivery(policy({ rolloutPercent: ROLLOUT_PERCENT_NONE })),
    ).resolves.toMatchObject({ inRollout: false });

    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("限量时按本机设备 id 的桶号判断：桶号小于比例才轮到", async () => {
    await expect(
      resolvePolicyDelivery(policy({ rolloutPercent: DEVICE_BUCKET + 1 })),
    ).resolves.toMatchObject({ inRollout: true });
    await expect(
      resolvePolicyDelivery(policy({ rolloutPercent: DEVICE_BUCKET })),
    ).resolves.toMatchObject({ inRollout: false });

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AUTH_GET_DEVICE_ID);
  });

  it("限量时读不到设备 id：按没轮到处理，只记日志", async () => {
    invokeCmdMock.mockRejectedValue(new Error("keyring locked"));

    await expect(
      resolvePolicyDelivery(policy({ rolloutPercent: ROLLOUT_PERCENT_FULL - 1 })),
    ).resolves.toEqual({ version: VERSION, silentInstall: true, inRollout: false });

    expect(warnMock).toHaveBeenCalledOnce();
  });

  it("没轮到放量不影响「允许静默安装」这一项本身", async () => {
    await expect(
      resolvePolicyDelivery(policy({ rolloutPercent: ROLLOUT_PERCENT_NONE })),
    ).resolves.toEqual({ version: VERSION, silentInstall: true, inRollout: false });
  });
});

describe("deliveryForVersion", () => {
  const RESOLVED = { version: VERSION, silentInstall: true, inRollout: false };

  it("版本号一致：采用算好的两项", () => {
    expect(deliveryForVersion(RESOLVED, VERSION)).toEqual({
      silentInstall: true,
      inRollout: false,
    });
  });

  it.each([
    ["策略说的是别的版本", RESOLVED, OTHER_VERSION],
    ["没有可用的配置", null, VERSION],
  ])("%s：不静默安装，也不限放量", (_name, resolved, version) => {
    expect(deliveryForVersion(resolved, version)).toEqual({
      silentInstall: false,
      inRollout: true,
    });
  });
});

describe("notifyOnlyVersion", () => {
  it("只提示且有新版本：返回策略里的版本号", () => {
    expect(notifyOnlyVersion(policy({ updateMode: UPDATE_MODE.NOTIFY }))).toBe(VERSION);
  });

  it.each([
    ["策略没读到", null],
    ["应用内安装", policy()],
    ["策略说没有更新", policy({ updateMode: UPDATE_MODE.NOTIFY, updateAvailable: false })],
    ["策略没带版本号", policy({ updateMode: UPDATE_MODE.NOTIFY, latestVersion: null })],
    ["版本号是空串", policy({ updateMode: UPDATE_MODE.NOTIFY, latestVersion: "" })],
  ])("%s：返回 null", (_name, input) => {
    expect(notifyOnlyVersion(input)).toBeNull();
  });
});

describe("NO_UPDATE_DELIVERY", () => {
  it("没有新版本时不静默安装，也不算没轮到", () => {
    expect(NO_UPDATE_DELIVERY).toEqual({ silentInstall: false, inRollout: true });
  });
});
