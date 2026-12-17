import { describe, expect, it } from "vitest";
import type { PluginRecord } from "../../generated/commands";
import { mapPluginTopbarItems } from "./pluginTopbarModel";

function record(
  pluginId: string,
  status: string,
  topbarItems: Array<Record<string, unknown>>,
): PluginRecord {
  return {
    plugin_id: pluginId,
    version: "1.0.0",
    source: "test",
    status,
    permissions: [],
    installed_at: 1,
    updated_at: 1,
    manifest: {
      schema_version: 3,
      plugin_id: pluginId,
      name: pluginId,
      version: "1.0.0",
      minimum_app_version: "0.3.0",
      contributions: { topbar_items: topbarItems },
      workers: [],
      requested_permissions: [],
      required_services: [],
      platforms: ["windows-x86_64"],
      files: {},
      publisher: "test",
      signature: "x".repeat(40),
    },
  } as unknown as PluginRecord;
}

describe("plugin topbar model", () => {
  it("keeps enabled items on their declared side and sorts by priority", () => {
    const records = [
      record("plugin.low", "enabled", [
        { id: "low", side: "right", label: "Low", priority: 1, refresh_seconds: 15 },
      ]),
      record("plugin.high", "enabled", [
        { id: "high", side: "right", label: "High", priority: 20, refresh_seconds: 15 },
        { id: "left", side: "left", label: "Left", priority: 99, refresh_seconds: 15 },
      ]),
      record("plugin.off", "disabled", [
        { id: "off", side: "right", label: "Off", priority: 100, refresh_seconds: 15 },
      ]),
    ];

    expect(mapPluginTopbarItems(records, "right").map((item) => item.contribution.id)).toEqual([
      "high",
      "low",
    ]);
  });

  it("preserves a generic sandbox surface without interpreting its content", () => {
    const [item] = mapPluginTopbarItems(
      [
        record("plugin.surface", "enabled", [
          {
            id: "status",
            side: "left",
            label: "Loading",
            entrypoint: "payload/ui/topbar.html",
            bridge_version: "1.0",
            min_width: 120,
            max_width: 260,
          },
        ]),
      ],
      "left",
    );
    expect(item.contribution.entrypoint).toBe("payload/ui/topbar.html");
    expect(item.contribution.min_width).toBe(120);
    expect(item.contribution.max_width).toBe(260);
  });

  it("maps the declared worker isolation into the topbar item policy", () => {
    const local = record("plugin.local", "enabled", [
      { id: "cpu", side: "right", label: "CPU", worker: "local" },
    ]);
    (local.manifest as unknown as { workers: unknown[] }).workers = [
      { id: "local", isolation: "dev_unrestricted" },
    ];
    expect(mapPluginTopbarItems([local], "right")[0].workerPolicy).toBe("unrestricted");
  });

  it("carries the manifest i18n so the surface can load plugin messages", () => {
    const localized = record("plugin.i18n", "enabled", [{ id: "a", side: "left", label: "A" }]);
    const i18n = { default_locale: "en", languages: [{ locale: "en" }] };
    (localized.manifest as unknown as { i18n: unknown }).i18n = i18n;
    expect(mapPluginTopbarItems([localized], "left")[0].i18n).toEqual(i18n);
    expect(
      mapPluginTopbarItems(
        [record("plugin.plain", "enabled", [{ id: "b", side: "left" }])],
        "left",
      )[0].i18n,
    ).toBeNull();
  });

  it("supports center and full workspace-topbar regions", () => {
    const records = [
      record("plugin.layout", "enabled", [
        { id: "center", side: "center", label: "Center" },
        { id: "full", side: "full", label: "Full" },
      ]),
    ];

    expect(mapPluginTopbarItems(records, "center")[0].contribution.id).toBe("center");
    expect(mapPluginTopbarItems(records, "full")[0].contribution.id).toBe("full");
  });
});
