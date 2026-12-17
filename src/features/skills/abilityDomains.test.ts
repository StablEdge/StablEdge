import { describe, expect, it } from "vitest";
import { ABILITY_DOMAIN_PLUGINS, hostHasAbilityDomain } from "./abilityDomains";

describe("hostHasAbilityDomain", () => {
  it("开放插件的系统上能力域一个不少", () => {
    for (const domain of ["all", "packs", "skills", "mcp", "cli", "plugins"] as const) {
      expect(hostHasAbilityDomain(domain, true)).toBe(true);
    }
  });

  it("不开放插件的系统上只少「插件」", () => {
    expect(hostHasAbilityDomain(ABILITY_DOMAIN_PLUGINS, false)).toBe(false);
    for (const domain of ["all", "packs", "skills", "mcp", "cli"] as const) {
      expect(hostHasAbilityDomain(domain, false)).toBe(true);
    }
  });
});
