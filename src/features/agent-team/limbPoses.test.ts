import { describe, expect, it } from "vitest";
import { LIMB_POSE, LIMB_POSES, moodPose } from "./limbPoses";
import { ROLE_MOOD, ROLE_MOODS } from "./roleMood";

describe("limbPoses", () => {
  it("每个姿势都是两只手、两条胳膊；负责人坐在大桌后不画腿，工位上侧坐画腿", () => {
    for (const pose of Object.values(LIMB_POSES)) {
      expect(pose.arms).toHaveLength(2);
      expect(pose.hands).toHaveLength(2);
      expect([0, 2]).toContain(pose.legs.length);
    }
    expect(LIMB_POSES[LIMB_POSE.TYPING].legs).toHaveLength(0);
    expect(LIMB_POSES[LIMB_POSE.RESTING].legs).toHaveLength(0);
    expect(LIMB_POSES[LIMB_POSE.SEATED_TYPING].legs).toHaveLength(2);
  });

  it("按状态选姿势", () => {
    expect(moodPose(ROLE_MOOD.FOCUSED)).toBe(LIMB_POSE.SEATED_TYPING);
    expect(moodPose(ROLE_MOOD.QUEUED)).toBe(LIMB_POSE.SEATED_RESTING);
    expect(moodPose(ROLE_MOOD.FISH)).toBe(LIMB_POSE.FISH);
    expect(moodPose(ROLE_MOOD.LEFT)).toBe(LIMB_POSE.CARRY);
    for (const mood of ROLE_MOODS) expect(LIMB_POSES[moodPose(mood)]).toBeDefined();
  });
});
