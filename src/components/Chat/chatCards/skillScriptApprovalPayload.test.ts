import { describe, expect, it } from "vitest";
import { parseSkillScriptApproval } from "./skillScriptApprovalPayload";

describe("parseSkillScriptApproval", () => {
  it("parses a structured TypeScript script call", () => {
    expect(
      parseSkillScriptApproval({
        action: "run_script",
        skill_name: "demo",
        path: "scripts/nested/run.mts",
        argv: ["a b", "&&"],
        timeout_seconds: 120,
        network_hosts: ["api.example.com"],
      }),
    ).toEqual({
      skillName: "demo",
      path: "scripts/nested/run.mts",
      argv: ["a b", "&&"],
      runtime: "TypeScript (tsx)",
      timeoutSeconds: 120,
      networkHosts: ["api.example.com"],
      networkSource: "explicit",
    });
  });

  it("marks scripts without declared hosts as undeclared, not offline", () => {
    const payload = parseSkillScriptApproval({
      action: "run_script",
      skill_name: "demo",
      path: "scripts/run.py",
    });
    expect(payload?.networkHosts).toEqual([]);
    expect(payload?.networkSource).toBe("undeclared");
  });

  it("rejects non run_script actions", () => {
    expect(parseSkillScriptApproval({ action: "load" })).toBeNull();
  });

  it("decodes provider-serialized arrays for the confirmation card", () => {
    const payload = parseSkillScriptApproval({
      action: "run_script",
      skill_name: "demo",
      path: "scripts/run.py",
      argv: '["sample.pdf"]',
      network_hosts: '["api.example.com"]',
    });
    expect(payload?.argv).toEqual(["sample.pdf"]);
    expect(payload?.networkHosts).toEqual(["api.example.com"]);
  });
});
