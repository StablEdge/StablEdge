import { describe, expect, it } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { searchPlugins, searchSettings, searchSkills } from "./capabilitySearch";

const LABELS: Record<string, string> = {
  "nav.group.general": "通用",
  "nav.group.browser": "浏览器",
  "nav.page.general.appearance": "语言与外观",
  "nav.page.browser.search": "搜索与常用网站",
  "nav.page.connect.overview": "总览",
  "nav.group.connect": "连接与账号",
  "nav.access": "接入",
  "general.language.title": "语言",
  "general.theme.title": "外观主题",
  "browser.searchEngine.title": "浏览器搜索引擎",
  "browser.vault.title": "密码保管箱",
  "agent.subagentSandbox.title": "子代理沙箱",
  "nav.page.agent.sandbox": "子代理沙箱",
  "nav.group.agent": "模型与 Agent",
};
/** 未登记的键翻成一个不会被中文查询命中的占位，免得裸键里的英文干扰断言。 */
const translate = (key: string) => LABELS[key] ?? `·${key}`;

function skill(partial: Partial<SkillInfo> & { name: string }): SkillInfo {
  return {
    description: "",
    version: "1",
    enabled: true,
    is_builtin: false,
    source_path: "",
    installed_at: 0,
    last_used_at: null,
    use_count: 0,
    ...partial,
  };
}

function plugin(partial: Partial<KnowledgePlugin> & { pluginId: string }): KnowledgePlugin {
  return {
    name: partial.pluginId,
    pluginType: "workspace",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "enabled",
    source: "local",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: [],
    optionalHostPermissions: [],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: [],
    hasWorkspaces: false,
    hasKnowledgeProviders: false,
    hasSkills: false,
    workers: [],
    ...partial,
  } as KnowledgePlugin;
}

describe("searchSettings", () => {
  it("lists only the groups for an empty query", () => {
    const hits = searchSettings("", translate, false);
    expect(hits.map((hit) => hit.key)).toEqual([
      "group:general",
      "group:projects",
      "group:agent",
      "group:memory",
      "group:browser",
      "group:connect",
      "group:data",
      "group:system",
      "group:advanced",
      "group:about",
    ]);
    expect(hits[0]).toMatchObject({ target: "general.appearance", title: "通用", subtitle: "" });
  });

  it("matches item titles and points them at their second-level page", () => {
    const hits = searchSettings("语言", translate, false);
    // 页名「语言与外观」本身也含「语言」，页在前、行在后。
    expect(hits).toEqual([
      {
        kind: "setting",
        key: "page:general.appearance",
        target: "general.appearance",
        title: "语言与外观",
        subtitle: "通用 › 语言与外观",
      },
      {
        kind: "setting",
        key: "general.appearance:general.language.title",
        target: "general.appearance",
        title: "语言",
        subtitle: "通用 › 语言与外观",
      },
    ]);
  });

  it("gives the group itself, not every page, when only the group name matches", () => {
    const hits = searchSettings("浏览器", translate, false);
    expect(hits.map((hit) => hit.key)).toEqual([
      "group:browser",
      "browser.search:browser.searchEngine.title",
    ]);
  });

  it("finds a page by its old tab name", () => {
    const hits = searchSettings("接入", translate, false);
    expect(hits[0]).toMatchObject({
      key: "page:connect.overview",
      target: "connect.overview",
      title: "总览",
      subtitle: "连接与账号 › 总览",
    });
  });

  it("does not repeat an item whose title is the page name", () => {
    const hits = searchSettings("子代理沙箱", translate, false);
    expect(hits.map((hit) => hit.key)).toEqual(["page:agent.sandbox"]);
  });
});

describe("searchSkills", () => {
  const skills = [
    skill({ name: "pdf-tools", description: "拆分与合并 PDF" }),
    skill({ name: "report", custom_name: "周报助手", description: "生成周报" }),
    skill({ name: "notes", description: "整理 report 笔记" }),
  ];

  it("matches name, custom name and description, title hits first", () => {
    expect(searchSkills("pdf", skills).map((hit) => hit.target)).toEqual(["pdf-tools"]);
    expect(searchSkills("notes", skills).map((hit) => hit.target)).toEqual(["notes"]);
    expect(searchSkills("整理", skills).map((hit) => hit.target)).toEqual(["notes"]);
    expect(searchSkills("周报", skills)[0]).toMatchObject({ target: "report", title: "周报助手" });
  });

  it("returns every skill for an empty query", () => {
    expect(searchSkills("  ", skills)).toHaveLength(3);
  });
});

describe("searchPlugins", () => {
  it("matches display name, id and description", () => {
    const plugins = [
      plugin({ pluginId: "com.acme.notion", displayName: "Notion 同步" }),
      plugin({ pluginId: "com.acme.pc", displayName: "电脑控制", description: "操作桌面窗口" }),
    ];
    expect(searchPlugins("notion", plugins, "zh-CN").map((hit) => hit.target)).toEqual([
      "com.acme.notion",
    ]);
    expect(searchPlugins("桌面", plugins, "zh-CN")[0]).toMatchObject({
      kind: "plugin",
      target: "com.acme.pc",
      title: "电脑控制",
      subtitle: "操作桌面窗口",
    });
  });
});
