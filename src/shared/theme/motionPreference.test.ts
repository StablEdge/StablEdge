// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { MOTION_FORCED_ATTR } from "../ui/motion/constants";
import {
  MOTION_PREF_ALWAYS,
  MOTION_PREF_DEFAULT,
  MOTION_PREF_SYSTEM,
  applyMotionPreference,
  resolvePersistedMotion,
} from "./motionPreference";

describe("applyMotionPreference", () => {
  it("始终开启挂属性、跟随系统撤属性，重复调用不出错", () => {
    const root = document.createElement("html");
    applyMotionPreference(MOTION_PREF_ALWAYS, root);
    applyMotionPreference(MOTION_PREF_ALWAYS, root);
    expect(root.hasAttribute(MOTION_FORCED_ATTR)).toBe(true);
    applyMotionPreference(MOTION_PREF_SYSTEM, root);
    expect(root.hasAttribute(MOTION_FORCED_ATTR)).toBe(false);
  });
});

describe("resolvePersistedMotion", () => {
  it("默认跟随系统、提示未关过", () => {
    expect(MOTION_PREF_DEFAULT).toBe(MOTION_PREF_SYSTEM);
    expect(resolvePersistedMotion({})).toEqual({
      motionPreference: MOTION_PREF_SYSTEM,
      motionOffNoticeDismissed: false,
    });
  });

  it("合法值原样读回", () => {
    expect(
      resolvePersistedMotion({ motionPreference: "always", motionOffNoticeDismissed: true }),
    ).toEqual({ motionPreference: MOTION_PREF_ALWAYS, motionOffNoticeDismissed: true });
  });

  it("非法值回落默认", () => {
    expect(
      resolvePersistedMotion({ motionPreference: "never", motionOffNoticeDismissed: "yes" }),
    ).toEqual({ motionPreference: MOTION_PREF_SYSTEM, motionOffNoticeDismissed: false });
    expect(resolvePersistedMotion({ motionPreference: null })).toEqual({
      motionPreference: MOTION_PREF_SYSTEM,
      motionOffNoticeDismissed: false,
    });
  });
});
