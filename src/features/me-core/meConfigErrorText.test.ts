import { describe, expect, it } from "vitest";
import { isStaleConfigError, meConfigErrorText } from "./meConfigErrorText";
import { MeConfigError } from "./meCoreApi";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key;

describe("meConfigErrorText (P-006)", () => {
  it("maps the provider-still-has-models 409 to text instead of the core's English message", () => {
    const error = new MeConfigError(409, {
      error_code: "CREDENTIAL_IN_USE",
      message: "2 model(s) still use provider 'deepseek'; delete or move them first",
    });
    expect(meConfigErrorText(t, error)).toBe("meCore.error.inUse");
  });

  it("keeps only the code for unknown core codes and host command errors", () => {
    expect(meConfigErrorText(t, new MeConfigError(500, { error_code: "BOOM", message: "x" }))).toBe(
      'meCore.error.other {"code":"BOOM"}',
    );
    expect(meConfigErrorText(t, { code: "SIDECAR_OP_FAILED", message: "raw" })).toBe(
      'meCore.error.other {"code":"SIDECAR_OP_FAILED"}',
    );
    expect(meConfigErrorText(t, new Error("network down"))).toBe("meCore.error.unknown");
  });

  it("flags revision conflicts and missing resources as stale", () => {
    expect(
      isStaleConfigError(new MeConfigError(409, { error_code: "MODEL_CONFIG_REVISION_CONFLICT" })),
    ).toBe(true);
    expect(isStaleConfigError(new MeConfigError(409, { error_code: "CREDENTIAL_IN_USE" }))).toBe(
      false,
    );
  });
});
