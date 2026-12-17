import { beforeEach, describe, expect, it, vi } from "vitest";

const sidecarFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/sidecar", () => ({ sidecarFetch }));

import { patchAgentGeneralSettings, sidecarPatchBody } from "./generalSettings";

describe("generalSettings PUT body（手机安全档契约 §7.11）", () => {
  beforeEach(() => sidecarFetch.mockReset().mockResolvedValue({}));

  it("去掉 agent_safety_confirmation_enabled，其余字段照旧", () => {
    const body = JSON.parse(
      sidecarPatchBody({ agent_safety_confirmation_enabled: false, harness_enabled: true }),
    );
    expect(body).toEqual({ harness_enabled: true });
  });

  it("即使调用方绕过类型塞进这个字段，PUT 也不带它", async () => {
    await patchAgentGeneralSettings({
      max_iterations: 5,
      agent_safety_confirmation_enabled: false,
    } as never);
    const [, init] = sidecarFetch.mock.calls[0];
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ max_iterations: 5 });
    expect(init.body).not.toContain("agent_safety_confirmation_enabled");
  });
});
