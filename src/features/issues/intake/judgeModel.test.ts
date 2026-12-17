import { describe, expect, it } from "vitest";
import type { IntakeSettings } from "../../../generated/commands";
import {
  JUDGE_MODEL_FOLLOW,
  judgeModelKeyOf,
  judgeModelState,
  withJudgeModelKey,
} from "./judgeModel";

const BASE = {
  mode: "observe",
  allowlist: [],
  bots: [],
  github: { enabled: false, login: "", repos: [] },
  feishu: { enabled: false, selfOpenId: "", chatIds: [], dmChatIds: [] },
  team: { enabled: false },
} as IntakeSettings;

describe("judgeModel", () => {
  it("legacy settings without the field follow Agent", () => {
    expect(judgeModelKeyOf(BASE)).toBe(JUDGE_MODEL_FOLLOW);
    expect(judgeModelKeyOf({ ...BASE, judgeModelKey: null } as IntakeSettings)).toBe("");
  });

  it("follow omits the field; a pick is trimmed and round-trips", () => {
    expect("judgeModelKey" in withJudgeModelKey(BASE, "  ")).toBe(false);
    const picked = withJudgeModelKey(BASE, " fast-model ");
    expect(picked.judgeModelKey).toBe("fast-model");
    expect(judgeModelKeyOf(picked)).toBe("fast-model");
  });

  it("classifies loading / no model / stale / ok", () => {
    expect(judgeModelState({ loaded: false, availableKeys: [], value: "" }).kind).toBe("loading");
    expect(judgeModelState({ loaded: true, availableKeys: [], value: "" }).kind).toBe("noModel");
    expect(judgeModelState({ loaded: true, availableKeys: ["a"], value: "gone" })).toEqual({
      kind: "stale",
      key: "gone",
    });
    expect(judgeModelState({ loaded: true, availableKeys: ["a"], value: "a" }).kind).toBe("ok");
    expect(judgeModelState({ loaded: true, availableKeys: ["a"], value: "" }).kind).toBe("ok");
  });
});
