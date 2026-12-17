import { describe, expect, it, vi } from "vitest";

vi.mock("../../../i18n/t", () => ({ tKb: (key: string) => `kb:${key}` }));

import { displayToolOutput } from "./toolOutputDisplay";

const t = (key: string) => `chat:${key}`;

describe("displayToolOutput — 本电脑模式服务权限", () => {
  it("shows the plain-language NOT_GRANTED text that points to the grant entry", () => {
    const output =
      'Error: plugin worker invocation failed: {"code":"PLUGIN_SERVICE_POLICY_NOT_GRANTED",' +
      '"category":"permission","summary":"PLUGIN_SERVICE_POLICY_NOT_GRANTED:service \\"x\\""}';
    expect(displayToolOutput("plugin_worker", "{}", output, t)).toBe(
      "kb:plugins.servicePolicy.error.notGranted",
    );
  });

  it("maps EXCEEDS_DECLARED and SPAWN_MISMATCH nested in a Worker failure", () => {
    const exceeds =
      "Error: plugin worker invocation failed: PLUGIN_WORKER_REMOTE_ERROR:" +
      "PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED:service declares sandbox";
    expect(displayToolOutput("plugin_worker", "{}", exceeds, t)).toBe(
      "kb:plugins.servicePolicy.error.exceedsDeclared",
    );
    const spawn = "Error: PLUGIN_SERVICE_POLICY_SPAWN_MISMATCH:pool";
    expect(displayToolOutput("plugin_worker", "{}", spawn, t)).toBe(
      "kb:plugins.servicePolicy.error.spawnMismatch",
    );
  });

  it("does not rewrite successful output that merely mentions the code", () => {
    const output = "说明文档：PLUGIN_SERVICE_POLICY_NOT_GRANTED 表示未授权";
    expect(displayToolOutput("custom_tool", "{}", output, t)).toBe(output);
  });
});
