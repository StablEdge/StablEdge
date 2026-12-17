import { describe, expect, it } from "vitest";
import { CommandError } from "../../platform/invoke";
import type { GlobalWorkerServiceRecord } from "../../platform/pluginWorkers";
import {
  SERVICE_POLICY_CODE,
  servicePolicyErrorKey,
  servicePolicyErrorMessage,
  unrestrictedServiceIds,
} from "./servicePolicy";

const t = (key: string) => `t:${key}`;

function commandError(code: string, message = code) {
  return new CommandError({ code, message, retryable: false });
}

describe("servicePolicyErrorKey", () => {
  it("maps the bare host codes", () => {
    expect(servicePolicyErrorKey(SERVICE_POLICY_CODE.NOT_GRANTED)).toBe(
      "plugins.servicePolicy.error.notGranted",
    );
    expect(servicePolicyErrorKey(SERVICE_POLICY_CODE.EXCEEDS_DECLARED)).toBe(
      "plugins.servicePolicy.error.exceedsDeclared",
    );
    expect(servicePolicyErrorKey(SERVICE_POLICY_CODE.SPAWN_MISMATCH)).toBe(
      "plugins.servicePolicy.error.spawnMismatch",
    );
  });

  it("finds NOT_GRANTED inside the Agent tool output", () => {
    const output =
      'Error: plugin worker invocation failed: {"code":"PLUGIN_SERVICE_POLICY_NOT_GRANTED",' +
      '"category":"permission","summary":"PLUGIN_SERVICE_POLICY_NOT_GRANTED:service \\"x\\""}';
    expect(servicePolicyErrorKey(output)).toBe("plugins.servicePolicy.error.notGranted");
  });

  it("finds codes nested in a Worker's host.service.invoke failure", () => {
    const nested =
      "PLUGIN_WORKER_REMOTE_ERROR:host.service.invoke failed: " +
      'PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED:service "x" declares policy "sandbox"';
    expect(servicePolicyErrorKey(nested)).toBe("plugins.servicePolicy.error.exceedsDeclared");
  });

  it("ignores empty and unrelated text", () => {
    expect(servicePolicyErrorKey(null)).toBeNull();
    expect(servicePolicyErrorKey("")).toBeNull();
    expect(servicePolicyErrorKey("PLUGIN_WORKER_TIMEOUT")).toBeNull();
  });
});

describe("servicePolicyErrorMessage", () => {
  it("translates grant-time refusals", () => {
    const message = (code: string) => servicePolicyErrorMessage(commandError(code), t);
    expect(message(SERVICE_POLICY_CODE.SERVICE_NOT_DECLARED)).toBe(
      "t:plugins.servicePolicy.error.serviceNotDeclared",
    );
    expect(message(SERVICE_POLICY_CODE.NOT_UNRESTRICTED)).toBe(
      "t:plugins.servicePolicy.error.notUnrestricted",
    );
  });

  it("translates runtime codes found in the message", () => {
    const error = commandError("PLUGIN_WORKER_REMOTE_ERROR", "PLUGIN_SERVICE_POLICY_NOT_GRANTED:x");
    expect(servicePolicyErrorMessage(error, t)).toBe("t:plugins.servicePolicy.error.notGranted");
  });

  it("leaves other failures to the caller", () => {
    expect(servicePolicyErrorMessage(commandError("PLUGIN_WORKER_DB"), t)).toBeNull();
    expect(servicePolicyErrorMessage(new Error("boom"), t)).toBeNull();
  });
});

describe("unrestrictedServiceIds", () => {
  it("keeps only services that declare unrestricted", () => {
    const records = [
      { status: "enabled", manifest: { service_id: "a", execution_policy: "unrestricted" } },
      { status: "enabled", manifest: { service_id: "b", execution_policy: "trusted" } },
      { status: "enabled", manifest: { service_id: "c" } },
    ] as unknown as GlobalWorkerServiceRecord[];
    expect([...unrestrictedServiceIds(records)]).toEqual(["a"]);
  });
});
