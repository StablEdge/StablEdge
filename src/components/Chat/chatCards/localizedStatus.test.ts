import i18next from "i18next";
import { beforeAll, describe, expect, it } from "vitest";
import { localizedStatus } from "./localizedStatus";

const EN_CHAT = {
  "status.thinking": "Thinking…",
  "status.runningTools": "Running tools",
  "status.llmRetry": "Retrying ({{attempt}}/{{maxAttempts}})",
  "status.llmThinkingDowngrade": "Lower effort ({{attempt}}/{{maxAttempts}})",
  "status.sandboxPreparing": "Preparing sandbox ({{processed}} items)",
  "status.sandboxResuming": "Not ready yet, resuming ({{processed}} items)",
};

const i18n = i18next.createInstance();

beforeAll(async () => {
  await i18n.init({
    lng: "en-US",
    ns: ["chat"],
    defaultNS: "chat",
    resources: { "en-US": { chat: EN_CHAT } },
  });
});

describe("localizedStatus", () => {
  const t = () => i18n.getFixedT("en-US", "chat");

  it("translates sidecar status references instead of showing Chinese", () => {
    expect(localizedStatus("@i18n:status.thinking", t())).toBe("Thinking…");
    expect(localizedStatus("@i18n:status.runningTools", t())).toBe("Running tools");
  });

  it("maps positional args to named interpolation values", () => {
    expect(localizedStatus("@i18n:status.llmRetry:2:3", t())).toBe("Retrying (2/3)");
    expect(localizedStatus("@i18n:status.llmThinkingDowngrade:1:2", t())).toBe(
      "Lower effort (1/2)",
    );
    expect(localizedStatus("@i18n:status.sandboxPreparing:35000", t())).toBe(
      "Preparing sandbox (35000 items)",
    );
    expect(localizedStatus("@i18n:status.sandboxResuming:800", t())).toBe(
      "Not ready yet, resuming (800 items)",
    );
  });

  it("falls back to thinking for empty status or unknown keys", () => {
    expect(localizedStatus(null, t())).toBe("Thinking…");
    expect(localizedStatus("", t())).toBe("Thinking…");
    expect(localizedStatus("@i18n:status.doesNotExist", t())).toBe("Thinking…");
  });

  it("keeps plain text from legacy sidecars untouched", () => {
    expect(localizedStatus("legacy text", t())).toBe("legacy text");
  });
});
