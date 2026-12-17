import { describe, expect, it } from "vitest";

import { MEMBER_STATE } from "./constants";
import { ROLE_EYES, ROLE_MOUTHS, ROLE_PRESETS } from "./roleAppearance";
import { isSlacking, memberMood, ROLE_MOOD, ROLE_MOODS, withMood } from "./roleMood";
import type { RunMember } from "./types";

const member = (patch: Partial<RunMember>): RunMember => ({
  roleId: "r",
  state: MEMBER_STATE.IDLE,
  queue: [],
  ...patch,
});

describe("roleMood", () => {
  it("工作中按进度分想思路、专注、快好了", () => {
    expect(memberMood(member({ state: MEMBER_STATE.WORKING, progress: 10 }))).toBe(
      ROLE_MOOD.THINKING,
    );
    expect(memberMood(member({ state: MEMBER_STATE.WORKING, progress: 50 }))).toBe(
      ROLE_MOOD.FOCUSED,
    );
    expect(memberMood(member({ state: MEMBER_STATE.WORKING, progress: 80 }))).toBe(
      ROLE_MOOD.ALMOST,
    );
    expect(memberMood(member({ state: MEMBER_STATE.WORKING }))).toBe(ROLE_MOOD.FOCUSED);
  });

  it("空闲时有排队是有新消息，没有就喝水、玩手机或摸鱼；被开除是离开", () => {
    expect(memberMood(member({ queue: [{ id: "q", from: "user", text: "x" }] }))).toBe(
      ROLE_MOOD.QUEUED,
    );
    const slack = ["a", "b", "c", "d"].map((roleId) => memberMood(member({ roleId })));
    for (const mood of slack) expect(isSlacking(mood)).toBe(true);
    expect(new Set(slack)).toEqual(new Set([ROLE_MOOD.DRINK, ROLE_MOOD.PHONE, ROLE_MOOD.FISH]));
    expect(memberMood(member({ roleId: "a" }))).toBe(slack[0]);
    expect(memberMood(member({ state: MEMBER_STATE.DISMISSED }))).toBe(ROLE_MOOD.LEFT);
  });

  it("表情包只换五官，形状和颜色保留角色自己的", () => {
    for (const mood of ROLE_MOODS) {
      const look = withMood(ROLE_PRESETS.sweet, mood);
      expect(look.shape).toBe(ROLE_PRESETS.sweet.shape);
      expect(look.color).toBe(ROLE_PRESETS.sweet.color);
      expect(ROLE_EYES).toContain(look.eyes);
      expect(ROLE_MOUTHS).toContain(look.mouth);
    }
  });
});
