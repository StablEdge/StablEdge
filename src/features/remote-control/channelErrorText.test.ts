import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { channelErrorText } from "./channelErrorText";

const t = ((key: string, options?: { defaultValue?: string }) =>
  key === "channel.errorCode.CHANNEL_PROVIDER_QQ_AUTH"
    ? "bad credential"
    : (options?.defaultValue ?? key)) as unknown as TFunction;

describe("channelErrorText", () => {
  it("maps a registered code to its text", () => {
    expect(channelErrorText(t, "CHANNEL_PROVIDER_QQ_AUTH")).toBe("bad credential");
  });

  it("shows the raw code when no text is registered", () => {
    // 码本身就是排障线索，退回原码而不是一句"未知错误"。
    expect(channelErrorText(t, "CHANNEL_PROVIDER_FOO_BAR")).toBe("CHANNEL_PROVIDER_FOO_BAR");
  });
});
