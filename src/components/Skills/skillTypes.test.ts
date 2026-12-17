import { describe, expect, it } from "vitest";
import { skillBadgeKey, skillCanUninstall, skillIsBuiltin, skillSourceKey } from "./skillTypes";

describe("skill source classification", () => {
  it("keeps explicit install provenance ahead of stale is_builtin", () => {
    expect(skillSourceKey({ source: "thirdparty", is_builtin: true })).toBe("thirdparty");
    expect(skillSourceKey({ source: "upload", is_builtin: true })).toBe("upload");
    expect(skillIsBuiltin({ source: "thirdparty", is_builtin: true })).toBe(false);
  });

  it("classifies plugin and uploaded skills independently", () => {
    expect(skillSourceKey({ source: "plugin", is_builtin: false })).toBe("plugin");
    expect(skillSourceKey({ source: "upload", is_builtin: false })).toBe("upload");
    expect(skillCanUninstall({ source: "plugin", is_builtin: false })).toBe(false);
    expect(skillCanUninstall({ source: "upload", is_builtin: false })).toBe(true);
  });

  it("keeps enterprise installs as an explicit source", () => {
    expect(skillSourceKey({ source: "enterprise_managed", is_builtin: false })).toBe(
      "enterprise_managed",
    );
    expect(skillCanUninstall({ source: "enterprise_managed", is_builtin: false })).toBe(true);
  });

  it("uses is_builtin only for legacy rows without a known source", () => {
    expect(skillSourceKey({ source: "", is_builtin: true })).toBe("builtin");
    expect(skillSourceKey({ source: "local", is_builtin: false })).toBe("agent");
  });
});

describe("carrier badge", () => {
  it("shows the carrier ahead of upload and agent sources", () => {
    expect(skillBadgeKey({ source: "upload", is_builtin: false, carrier: "cli" })).toBe("cli");
    expect(skillBadgeKey({ source: "upload", is_builtin: false, carrier: "mcp" })).toBe("mcp");
    expect(skillBadgeKey({ source: "local", is_builtin: false, carrier: "cli" })).toBe("cli");
  });

  it("keeps plugin and other explicit sources ahead of the carrier", () => {
    expect(skillBadgeKey({ source: "plugin", is_builtin: false, carrier: "cli" })).toBe("plugin");
    expect(skillBadgeKey({ source: "marketplace", is_builtin: false, carrier: "mcp" })).toBe(
      "marketplace",
    );
    expect(skillBadgeKey({ source: "builtin", is_builtin: true, carrier: "cli" })).toBe("builtin");
  });

  it("falls back to the source when the carrier is empty or unknown", () => {
    expect(skillBadgeKey({ source: "upload", is_builtin: false, carrier: null })).toBe("upload");
    expect(skillBadgeKey({ source: "upload", is_builtin: false })).toBe("upload");
    expect(
      skillBadgeKey({ source: "upload", is_builtin: false, carrier: "other" as unknown as "cli" }),
    ).toBe("upload");
  });

  it("does not change source classification or uninstall rules", () => {
    const skill = { source: "upload", is_builtin: false, carrier: "cli" as const };
    expect(skillSourceKey(skill)).toBe("upload");
    expect(skillCanUninstall(skill)).toBe(true);
  });
});
