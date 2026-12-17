import { describe, expect, it } from "vitest";
import {
  listSupportedLanguageLabels,
  pickI18nEntry,
  resolveDescription,
  resolvePluginDisplayName,
  resolvePluginType,
  resolveWorkspaceTitle,
  type PluginI18n,
} from "./i18n";

const i18n = {
  default_locale: "en-US",
  languages: [
    {
      locale: "zh-CN",
      label: "简体中文",
      display_name: "黑曜石笔记",
      description: null,
      workspaces: { main: { title: "笔记" } },
      ui_catalog: "payload/i18n/zh-CN.json",
    },
    {
      locale: "en-US",
      label: "English",
      display_name: "Obsidian Notes",
      description: "Local Markdown notes vault",
      workspaces: { main: { title: "Notes" } },
      ui_catalog: "payload/i18n/en-US.json",
    },
  ],
} as unknown as PluginI18n;

const manifest = {
  name: "obsidian-notes",
  display_name: "Obsidian",
  description: "root description",
  i18n,
  contributions: { workspaces: [{ id: "main" }], knowledge_providers: [], skills: [] },
};

describe("pickI18nEntry", () => {
  it("prefers the exact locale", () => {
    expect(pickI18nEntry(i18n, "zh-CN")?.locale).toBe("zh-CN");
  });

  it("falls back to the language-only entry", () => {
    const langOnly = {
      default_locale: "en-US",
      languages: [
        { locale: "zh", label: "中文", display_name: "笔记", workspaces: {} },
        { locale: "en-US", label: "English", display_name: "Notes", workspaces: {} },
      ],
    } as unknown as PluginI18n;
    expect(pickI18nEntry(langOnly, "zh-TW")?.locale).toBe("zh");
  });

  it("falls back to default_locale, then to null", () => {
    expect(pickI18nEntry(i18n, "fr-FR")?.locale).toBe("en-US");
    expect(pickI18nEntry(undefined, "en-US")).toBeNull();
  });
});

describe("display resolution", () => {
  it("uses the matched language entry", () => {
    expect(resolvePluginDisplayName(manifest, "zh-CN")).toBe("黑曜石笔记");
  });

  it("never borrows a missing field from another language", () => {
    // zh-CN 条目没有 description：回退根字段，而不是 en-US 的那句。
    expect(resolveDescription(manifest, "zh-CN")).toBe("root description");
  });

  it("falls back to root display_name then manifest name", () => {
    expect(resolvePluginDisplayName({ name: "raw", display_name: "Root" }, "zh-CN")).toBe("Root");
    expect(resolvePluginDisplayName({ name: "raw" }, "zh-CN")).toBe("raw");
  });

  it("lists language labels for the card", () => {
    expect(listSupportedLanguageLabels(i18n)).toEqual(["简体中文", "English"]);
  });
});

describe("resolveWorkspaceTitle", () => {
  const workspace = { id: "main", title: "Main" };

  it("prefers the runtime ui.set_title override", () => {
    expect(resolveWorkspaceTitle(workspace, i18n, "zh-CN", "改过的标题")).toBe("改过的标题");
  });

  it("uses the language entry title, then the manifest title", () => {
    expect(resolveWorkspaceTitle(workspace, i18n, "zh-CN")).toBe("笔记");
    expect(resolveWorkspaceTitle(workspace, null, "zh-CN")).toBe("Main");
  });
});

describe("resolvePluginType", () => {
  it("honours a declared enum value", () => {
    expect(resolvePluginType({ name: "x", plugin_type: "integration" })).toBe("integration");
  });

  it("ignores an unknown value and derives instead", () => {
    expect(
      resolvePluginType({
        name: "x",
        plugin_type: "nonsense",
        contributions: { workspaces: [{ id: "main" }], knowledge_providers: [], skills: [] },
      }),
    ).toBe("workspace");
  });

  it("derives in priority order: workspace > knowledge > skill > integration > utility", () => {
    expect(
      resolvePluginType({
        name: "x",
        contributions: { workspaces: [], knowledge_providers: [{}], skills: [{}] },
      }),
    ).toBe("knowledge");
    expect(resolvePluginType({ name: "x", contributions: { workspaces: [], skills: [{}] } })).toBe(
      "skill",
    );
    expect(
      resolvePluginType({ name: "x", requested_permissions: [{ permission: "net.fetch" }] }),
    ).toBe("integration");
    expect(resolvePluginType({ name: "x" })).toBe("utility");
  });
});
