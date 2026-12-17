import { describe, expect, it } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import enKb from "../../i18n/locales/en-US/kb.json";
import zhKb from "../../i18n/locales/zh-CN/kb.json";
import {
  formatPluginPermissionLabel,
  formatPluginTypeLabel,
  pluginPermissionCodes,
} from "./permissionLabels";

describe("pluginPermissionCodes", () => {
  it("uses v2 capabilities when present", () => {
    const manifest = {
      capabilities: ["ui.workspace", "storage.kv"],
    } as PluginManifest;
    expect(pluginPermissionCodes(manifest)).toEqual(["ui.workspace", "storage.kv"]);
  });

  it("derives labels from v3 requested_permissions when capabilities omitted", () => {
    const manifest = {
      requested_permissions: [
        { permission: "storage.kv", worker: "main", optional: true },
        { permission: "agent.context", worker: "main", optional: true },
      ],
      contributions: {
        workspaces: [{ id: "main" }],
        skills: [],
        knowledge_providers: [],
        resources: [],
      },
    } as unknown as PluginManifest;
    expect(pluginPermissionCodes(manifest)).toEqual([
      "agent.context",
      "storage.kv",
      "ui.workspace",
    ]);
  });

  it("survives undefined capabilities", () => {
    expect(pluginPermissionCodes({} as PluginManifest)).toEqual([]);
  });
});

describe("host vocabulary formatting", () => {
  const t = ((key: string) =>
    ({
      "plugins.permission.ui_workspace": "工作区界面",
      "plugins.type.workspace": "工作区",
    })[key] ?? "") as never;

  it("maps a known permission code through the host vocabulary", () => {
    expect(formatPluginPermissionLabel("ui.workspace", t)).toBe("工作区界面");
  });

  it("falls back to the raw code when the host has no label", () => {
    expect(formatPluginPermissionLabel("some.future.permission", t)).toBe("some.future.permission");
  });

  it("maps Agent Lite and account permissions through the host vocabulary", () => {
    const echoKey = ((key: string) => key) as never;
    const expected: Record<string, string> = {
      "agent.lite": "plugins.permission.agent_lite",
      "account.balance": "plugins.permission.account_balance",
      "account.usage.models": "plugins.permission.account_usage_models",
      "account.usage": "plugins.permission.account_usage",
    };
    for (const [code, key] of Object.entries(expected)) {
      expect(formatPluginPermissionLabel(code, echoKey)).toBe(key);
      expect(Object.keys(zhKb)).toContain(key);
      expect(Object.keys(enKb)).toContain(key);
    }
  });

  it("maps plugin types and falls back to the raw value", () => {
    expect(formatPluginTypeLabel("workspace", t)).toBe("工作区");
    expect(formatPluginTypeLabel("unknown", t)).toBe("unknown");
  });
});
