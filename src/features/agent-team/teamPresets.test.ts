import { describe, expect, it } from "vitest";
import { ROLE_CAPABILITY } from "./constants";
import { ROLE_PRESETS } from "./roleAppearance";
import { PRESET_TEAMS, presetRoles } from "./teamPresets";

/** 与宿主 `src-tauri/src/team/constants.rs` 的档位工具一致。 */
const READONLY_TOOLS = [
  "text_file",
  "office",
  "pdf_read",
  "web_search",
  "fetch_page",
  "browser",
  "analyze_image",
  "calculator",
  "skill",
];
const OPERABLE_TOOLS = [
  ...READONLY_TOOLS,
  "terminal",
  "take_screenshot",
  "creative_image",
  "skill_install",
  "secret_env",
  "artifact_report",
  "rule_proposal",
];

describe("teamPresets", () => {
  it("每个预设角色都过得了宿主校验", () => {
    for (const team of PRESET_TEAMS) {
      for (const role of presetRoles(team)) {
        const allowed =
          role.capability === ROLE_CAPABILITY.OPERABLE ? OPERABLE_TOOLS : READONLY_TOOLS;
        expect(
          role.tools.every((tool) => allowed.includes(tool)),
          role.name,
        ).toBe(true);
        expect(new Set(role.tools).size).toBe(role.tools.length);
        expect(role.name.length).toBeLessThanOrEqual(40);
        expect(role.description.length).toBeLessThanOrEqual(200);
        expect(role.rolePrompt.length).toBeLessThanOrEqual(8000);
        expect(ROLE_PRESETS[role.look]).toBeDefined();
      }
      expect(team.members.length).toBeGreaterThanOrEqual(1);
      expect(team.members.length + 1).toBeLessThanOrEqual(12);
    }
  });

  it("团队名与角色名不重复，按名字复用时不会认错人", () => {
    const teamNames = PRESET_TEAMS.map((team) => team.name);
    expect(new Set(teamNames).size).toBe(teamNames.length);
    const roleNames = PRESET_TEAMS.flatMap((team) => presetRoles(team).map((role) => role.name));
    expect(new Set(roleNames).size).toBe(roleNames.length);
  });
});
