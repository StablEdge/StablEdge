import { describe, expect, it } from "vitest";

import { UNSUPPORTED_LID_AWAKE_STATUS, type LidAwakeStatus } from "../../platform/lidAwake";
import {
  isPresetThreshold,
  lidStatusLine,
  lidTransitionNotice,
  lidTrayStatusLine,
} from "./lidStatusText";

function status(patch: Partial<LidAwakeStatus>): LidAwakeStatus {
  return {
    ...UNSUPPORTED_LID_AWAKE_STATUS,
    supported: true,
    unsupportedReason: null,
    helper: "enabled",
    state: "active",
    hasBattery: true,
    batteryPercent: 64,
    onAc: false,
    config: { enabled: true, batteryThreshold: 20, thermalGuard: true },
    ...patch,
  };
}

describe("lidStatusLine", () => {
  it("shows battery level and threshold while active on battery", () => {
    expect(lidStatusLine(status({}))).toMatchObject({
      key: "macLid.status.activeBattery",
      tone: "active",
      values: { percent: 64, threshold: 20 },
    });
  });

  it("omits the threshold when it is unlimited", () => {
    const line = lidStatusLine(
      status({ config: { enabled: true, batteryThreshold: 0, thermalGuard: true } }),
    );
    expect(line.key).toBe("macLid.status.activeBatteryNoLimit");
  });

  it("distinguishes desktops without a battery", () => {
    expect(lidStatusLine(status({ hasBattery: false, onAc: true })).key).toBe(
      "macLid.status.activeAc",
    );
    expect(lidStatusLine(status({ onAc: true })).key).toBe("macLid.status.activeAcBattery");
  });

  it("asks for approval with a link", () => {
    const line = lidStatusLine(status({ state: "needs_approval", helper: "requires_approval" }));
    expect(line).toMatchObject({ key: "macLid.status.needsApproval", tone: "warning" });
  });

  it("explains why it is unavailable", () => {
    expect(lidStatusLine(UNSUPPORTED_LID_AWAKE_STATUS).key).toBe("macLid.status.unbundled");
    expect(
      lidStatusLine({ ...UNSUPPORTED_LID_AWAKE_STATUS, unsupportedReason: "macos_version" }).key,
    ).toBe("macLid.status.needsMacos13");
  });
});

describe("lidTrayStatusLine", () => {
  it("hides the tray line when unsupported and shortens off", () => {
    expect(lidTrayStatusLine(UNSUPPORTED_LID_AWAKE_STATUS)).toBeNull();
    expect(lidTrayStatusLine(status({ state: "off" }))?.key).toBe("macLid.tray.off");
  });
});

describe("lidTransitionNotice", () => {
  it("notifies when pausing for low battery and when resuming", () => {
    const active = status({});
    const paused = status({ state: "paused_battery", batteryPercent: 19 });
    expect(lidTransitionNotice(active, paused)).toMatchObject({
      title: { key: "macLid.notify.pausedTitle" },
      body: { key: "macLid.notify.pausedBattery", values: { percent: 19 } },
    });
    expect(lidTransitionNotice(paused, status({ onAc: true }))?.title.key).toBe(
      "macLid.notify.resumedTitle",
    );
  });

  it("stays quiet on first load, unchanged state, or user toggles", () => {
    expect(lidTransitionNotice(null, status({ state: "paused_thermal" }))).toBeNull();
    expect(lidTransitionNotice(status({}), status({}))).toBeNull();
    expect(lidTransitionNotice(status({}), status({ state: "off" }))).toBeNull();
    expect(lidTransitionNotice(status({ state: "off" }), status({}))).toBeNull();
  });
});

describe("isPresetThreshold", () => {
  it("treats other values as custom", () => {
    expect(isPresetThreshold(20)).toBe(true);
    expect(isPresetThreshold(0)).toBe(true);
    expect(isPresetThreshold(15)).toBe(false);
  });
});
