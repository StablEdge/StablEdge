import { describe, expect, it } from "vitest";
import { summarizeInstallLocations } from "./installLocationSummary";

/** 与信息条目录同口径：只剩开窗菜单项的条目安装后不会出现，安装页也不列。 */
function profileManifest(windows: Record<string, unknown>[]): Record<string, unknown> {
  return {
    contributions: {
      workspaces: [{ id: "float_ui", title: "Float" }],
      pages: [{ id: "home", title: "Board", workspace: "float_ui" }],
      windows,
      profile_items: [
        { id: "status", label: "Online", menu: [] },
        {
          id: "window_only",
          label: "Window only",
          menu: [{ id: "win", label: "Open", opens: { kind: "window", id: "clock" } }],
        },
        {
          id: "workspace_only",
          label: "Workspace only",
          menu: [{ id: "ws", label: "Open", opens: { kind: "workspace", id: "float_ui" } }],
        },
        {
          id: "mixed",
          label: "Mixed",
          menu: [
            { id: "win", label: "Open", opens: { kind: "window", id: "clock" } },
            { id: "page", label: "Board", opens: { kind: "page", id: "home" } },
          ],
        },
        {
          id: "ghost",
          label: "Ghost",
          menu: [{ id: "page", label: "Gone", opens: { kind: "page", id: "missing" } }],
        },
      ],
    },
  };
}

describe("summarizeInstallLocations profile items", () => {
  it("drops items whose only menu entries open a window", () => {
    const summary = summarizeInstallLocations(
      profileManifest([{ id: "clock", workspace: "float_ui", launch: "window" }]),
    );
    expect(summary.profileItems).toEqual(["Online", "Mixed"]);
  });

  it("keeps workspace menu items when the workspace still renders a panel", () => {
    const summary = summarizeInstallLocations(
      profileManifest([{ id: "clock", workspace: "float_ui", launch: "panel" }]),
    );
    expect(summary.profileItems).toEqual(["Online", "Workspace only", "Mixed"]);
  });

  it("checks workspace targets against legacy top-level workspaces too", () => {
    const summary = summarizeInstallLocations({
      workspaces: [{ id: "legacy" }],
      contributions: {
        profile_items: [
          {
            id: "legacy_item",
            label: "Legacy",
            menu: [{ id: "ws", label: "Open", opens: { kind: "workspace", id: "legacy" } }],
          },
        ],
      },
    });
    expect(summary.profileItems).toEqual(["Legacy"]);
  });
});
