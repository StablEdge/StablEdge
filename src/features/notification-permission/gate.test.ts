import { describe, expect, it } from "vitest";

import { shouldPromptNotificationPermission } from "./gate";
import type { NotificationPromptGateInput } from "./gate";

const BASE: NotificationPromptGateInput = {
  prefsLoaded: true,
  setupCompleted: true,
  alreadyPrompted: false,
  authorization: "not_determined",
};

describe("shouldPromptNotificationPermission", () => {
  it("prompts an existing user whose permission was never requested", () => {
    expect(shouldPromptNotificationPermission(BASE)).toBe(true);
  });

  it("still prompts when permission was denied, since only System Settings can fix it", () => {
    expect(shouldPromptNotificationPermission({ ...BASE, authorization: "denied" })).toBe(true);
  });

  it("stays silent once permission is granted", () => {
    expect(shouldPromptNotificationPermission({ ...BASE, authorization: "authorized" })).toBe(
      false,
    );
  });

  it("stays silent where the platform has no permission to grant", () => {
    expect(shouldPromptNotificationPermission({ ...BASE, authorization: "unsupported" })).toBe(
      false,
    );
  });

  it("waits for the authorization lookup instead of prompting on unknown state", () => {
    expect(shouldPromptNotificationPermission({ ...BASE, authorization: null })).toBe(false);
  });

  it("never prompts twice", () => {
    expect(shouldPromptNotificationPermission({ ...BASE, alreadyPrompted: true })).toBe(false);
  });

  it("waits for preferences, otherwise it cannot know whether it already prompted", () => {
    expect(shouldPromptNotificationPermission({ ...BASE, prefsLoaded: false })).toBe(false);
  });

  it("leaves new users to the onboarding wizard step", () => {
    expect(shouldPromptNotificationPermission({ ...BASE, setupCompleted: false })).toBe(false);
  });
});
