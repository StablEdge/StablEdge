import { describe, expect, it } from "vitest";

import { isIntroBusy, type IntroBusyInput } from "./introBusy";

/** 保护清单 §98：首装时授权向导不盖住首次使用导览。 */
const idle: IntroBusyInput = {
  activated: true,
  active: false,
  layoutPromptPending: false,
  introCompleted: true,
  skippedByEnv: false,
};

describe("isIntroBusy", () => {
  it("is busy before the intro gate has decided on a fresh install", () => {
    expect(isIntroBusy({ ...idle, activated: false, introCompleted: false })).toBe(true);
  });

  it("is busy while the intro or its layout question is on screen", () => {
    expect(isIntroBusy({ ...idle, active: true })).toBe(true);
    expect(isIntroBusy({ ...idle, layoutPromptPending: true })).toBe(true);
  });

  it("is idle after the intro was postponed, finished or settled for a returning user", () => {
    expect(isIntroBusy({ ...idle, introCompleted: false })).toBe(false);
    expect(isIntroBusy(idle)).toBe(false);
    expect(isIntroBusy({ ...idle, activated: false })).toBe(false);
  });

  it("never blocks E2E builds that skip the intro", () => {
    expect(
      isIntroBusy({ ...idle, activated: false, introCompleted: false, skippedByEnv: true }),
    ).toBe(false);
  });
});
