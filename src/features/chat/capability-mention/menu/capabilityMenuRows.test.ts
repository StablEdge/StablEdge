import { describe, expect, it } from "vitest";
import type { CapabilityRef } from "../../../../entities/chat";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import {
  CAPABILITY_MENU_GROUP_PREVIEW,
  buildCapabilityMenuRows,
  capabilityMenuCounts,
  isSelectableMenuRow,
  parseCapabilityMenuQuery,
  scoreCapabilityMenuText,
  type CapabilityMenuInput,
  type CapabilityMenuRow,
} from "./capabilityMenuRows";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { CAPABILITY_REASON, type CapabilityReason } from "../ref/constants";

function item(
  ref: CapabilityRef,
  description = "",
  reason: CapabilityReason | null = null,
  serverId?: string,
): CapabilityItem {
  return { ref, description, reason, notice: null, serverId };
}

const plugin = (target: string, reason: CapabilityReason | null = null) =>
  item({ kind: "plugin", title: target, target }, `${target} 插件`, reason);
const server = (name: string, reason: CapabilityReason | null = null) =>
  item({ kind: "mcp_server", title: name, target: name }, `${name} 服务`, reason, `id-${name}`);
const tool = (srv: string, name: string) =>
  item(
    { kind: "mcp_tool", title: name, target: `mcp__${srv}__${name}` },
    `${name} 工具`,
    null,
    `id-${srv}`,
  );
const cli = (name: string) => item({ kind: "cli", title: name, target: name }, `${name} 命令`);

function input(overrides: Partial<CapabilityMenuInput> = {}): CapabilityMenuInput {
  return {
    skills: [{ name: "pdf", description: "整理 PDF" }],
    items: [plugin("ppt"), server("github"), cli("gh")],
    toolsByServer: {},
    query: "",
    tab: "all",
    expanded: new Set(),
    pinned: new Set(),
    localAllowed: true,
    ...overrides,
  };
}

/** 行的简写：`header:skill`、`item:pdf`、`tool:create_issue`、`more:plugin:2`… */
function shape(rows: CapabilityMenuRow[]): string[] {
  return rows.map((row) => {
    switch (row.type) {
      case "item":
      case "tool":
        return `${row.type}:${row.entry.name}`;
      case "header":
        return `header:${row.kind}:${row.count}`;
      case "more":
        return `more:${row.kind}:${row.count}`;
      case "mode":
      case "emptyInline":
      case "emptyBig":
        return `${row.type}:${row.kind}`;
      default:
        return row.type;
    }
  });
}

describe("parseCapabilityMenuQuery", () => {
  it("分类前缀切 tab，余下是过滤词；大小写不敏感", () => {
    expect(parseCapabilityMenuQuery("mcp:git")).toEqual({ tab: "mcp", text: "git" });
    expect(parseCapabilityMenuQuery("CLI:")).toEqual({ tab: "cli", text: "" });
    expect(parseCapabilityMenuQuery("pdf")).toEqual({ tab: null, text: "pdf" });
    expect(parseCapabilityMenuQuery("foo:bar")).toEqual({ tab: null, text: "foo:bar" });
  });
});

describe("scoreCapabilityMenuText", () => {
  it("名字前缀 > 名字 / 别名包含 > 只有描述命中 > 不命中", () => {
    expect(scoreCapabilityMenuText("github", "", "", "git")).toBe(4);
    expect(scoreCapabilityMenuText("my-github", "", "", "git")).toBe(3);
    expect(scoreCapabilityMenuText("PPT", "demo.ppt-maker", "", "maker")).toBe(3);
    expect(scoreCapabilityMenuText("PPT", "", "做幻灯片", "幻灯")).toBe(1);
    expect(scoreCapabilityMenuText("PPT", "", "做幻灯片", "xyz")).toBe(0);
  });
});

describe("buildCapabilityMenuRows", () => {
  it("全部都没装时是 allEmpty", () => {
    expect(shape(buildCapabilityMenuRows(input({ skills: [], items: [] })))).toEqual(["allEmpty"]);
  });

  it("「全部」按 技能 → 插件 → MCP → CLI 分组，插件自带技能不进技能组", () => {
    const rows = buildCapabilityMenuRows(
      input({
        skills: [
          { name: "pdf", description: "" },
          { name: "plugin.ppt", description: "" },
        ],
      }),
    );
    expect(shape(rows)).toEqual([
      "header:skill:1",
      "item:pdf",
      "header:plugin:1",
      "item:ppt",
      "header:mcp:1",
      "item:github",
      "header:cli:1",
      "item:gh",
    ]);
  });

  it("无过滤词时每组只预览前几个，余下折成「其余 N 个」；有过滤词时全部列出", () => {
    const plugins = ["a1", "a2", "a3", "a4", "a5", "a6"].map((name) => plugin(name));
    const rows = buildCapabilityMenuRows(input({ skills: [], items: plugins }));
    const pluginItems = rows.filter((row) => row.type === "item");
    expect(pluginItems).toHaveLength(CAPABILITY_MENU_GROUP_PREVIEW);
    expect(shape(rows)).toContain(`more:plugin:${plugins.length - CAPABILITY_MENU_GROUP_PREVIEW}`);
    const filtered = buildCapabilityMenuRows(input({ skills: [], items: plugins, query: "a" }));
    expect(filtered.filter((row) => row.type === "item")).toHaveLength(plugins.length);
    expect(filtered.some((row) => row.type === "more")).toBe(false);
  });

  it("组内可用在前，置顶的排在可用项最前", () => {
    const rows = buildCapabilityMenuRows(
      input({
        skills: [],
        tab: "plugin",
        items: [plugin("off", CAPABILITY_REASON.PLUGIN_DISABLED), plugin("b"), plugin("c")],
        pinned: new Set(["plugin:c"]),
      }),
    );
    expect(shape(rows)).toEqual(["item:c", "item:b", "item:off"]);
  });

  it("工作区插件：本对话已打开的照常排，没打开的排在可用项之后、不可用项之前（置顶也不越过）", () => {
    const workspace = { pluginId: "x" } as unknown as AvailablePluginWorkspace;
    const ws = (target: string, active: boolean): CapabilityItem => ({
      ...plugin(target),
      pluginAccess: "workspace",
      workspace,
      active,
    });
    const rows = buildCapabilityMenuRows(
      input({
        skills: [],
        tab: "plugin",
        items: [
          ws("closed", false),
          plugin("off", CAPABILITY_REASON.PLUGIN_DISABLED),
          ws("opened", true),
          plugin("conv"),
        ],
        pinned: new Set(["plugin:closed"]),
      }),
    );
    expect(shape(rows)).toEqual(["item:opened", "item:conv", "item:closed", "item:off"]);
  });

  it("有过滤词时按分数排序", () => {
    const rows = buildCapabilityMenuRows(
      input({ skills: [], tab: "cli", items: [cli("xgit"), cli("git")], query: "git" }),
    );
    expect(shape(rows)).toEqual(["item:git", "item:xgit"]);
  });

  it("当前档位不给本地能力时，MCP / CLI 整组换成模式提示", () => {
    const rows = buildCapabilityMenuRows(input({ localAllowed: false }));
    expect(shape(rows)).toEqual([
      "header:skill:1",
      "item:pdf",
      "header:plugin:1",
      "item:ppt",
      "header:mcp:1",
      "mode:mcp",
      "header:cli:1",
      "mode:cli",
    ]);
  });

  it("空组：「全部」里是一行提示，单个分类里是大空状态", () => {
    const all = buildCapabilityMenuRows(input({ items: [plugin("ppt")] }));
    expect(shape(all)).toContain("emptyInline:mcp");
    expect(shape(all)).toContain("header:cli:0");
    expect(shape(buildCapabilityMenuRows(input({ items: [], tab: "mcp" })))).toEqual([
      "emptyBig:mcp",
    ]);
  });

  it("过滤无果是 nomatch；有命中时空组不出现", () => {
    expect(shape(buildCapabilityMenuRows(input({ query: "zzz" })))).toEqual(["nomatch"]);
    expect(shape(buildCapabilityMenuRows(input({ query: "pdf" })))).toEqual([
      "header:skill:1",
      "item:pdf",
    ]);
  });

  it("过滤词命中 MCP 工具时，工具挂在服务器下面；服务器不可用时不展开", () => {
    const toolsByServer = { "id-github": [tool("github", "create_issue"), tool("github", "list")] };
    const rows = buildCapabilityMenuRows(
      input({ skills: [], tab: "mcp", query: "issue", toolsByServer }),
    );
    expect(shape(rows)).toEqual(["item:github", "tool:create_issue"]);
    const off = buildCapabilityMenuRows(
      input({
        skills: [],
        tab: "mcp",
        query: "issue",
        items: [server("github", CAPABILITY_REASON.MCP_DISABLED)],
        toolsByServer,
      }),
    );
    expect(shape(off)).toEqual(["nomatch"]);
  });

  it("展开的服务器列出全部已加载工具", () => {
    const toolsByServer = { "id-github": [tool("github", "create_issue"), tool("github", "list")] };
    const rows = buildCapabilityMenuRows(
      input({ tab: "mcp", toolsByServer, expanded: new Set(["id-github"]) }),
    );
    expect(shape(rows)).toEqual(["item:github", "tool:create_issue", "tool:list"]);
    const head = rows[0];
    expect(head.type === "item" && head.expanded).toBe(true);
  });

  it("只有条目、工具、「其余 N 个」可选", () => {
    const rows = buildCapabilityMenuRows(input());
    expect(rows.filter(isSelectableMenuRow).map((row) => row.type)).toEqual([
      "item",
      "item",
      "item",
      "item",
    ]);
  });
});

describe("功力包分组", () => {
  const packs = [
    { id: "p-week", name: "写周报", description: "周报三件套", memberCount: 3 },
    { id: "p-ppt", name: "做汇报", description: "", memberCount: 2 },
  ];

  it("「全部」里功力包排在技能前面，条目带包本身", () => {
    const rows = buildCapabilityMenuRows(input({ packs }));
    expect(shape(rows).slice(0, 4)).toEqual([
      "header:pack:2",
      "item:写周报",
      "item:做汇报",
      "header:skill:1",
    ]);
    const first = rows[1];
    expect(first.type === "item" && first.entry.pack?.id).toBe("p-week");
    expect(first.type === "item" && first.entry.pinKey).toBe("pack:p-week");
  });

  it("没有功力包时「全部」里不出空提示，功力包 tab 给大空状态", () => {
    expect(shape(buildCapabilityMenuRows(input()))).not.toContain("emptyInline:pack");
    expect(shape(buildCapabilityMenuRows(input({ tab: "pack" })))).toEqual(["emptyBig:pack"]);
  });

  it("只有功力包时不算「什么都没装」，其余分类照旧给空提示", () => {
    const text = shape(buildCapabilityMenuRows(input({ skills: [], items: [], packs }))).join(" ");
    expect(text).toMatch(/^header:pack:2 item:写周报 item:做汇报 header:skill:0 emptyInline:skill/);
  });

  it("pack: 前缀直达功力包分类，按名字和说明过滤", () => {
    expect(parseCapabilityMenuQuery("pack:周")).toEqual({ tab: "pack", text: "周" });
    const rows = buildCapabilityMenuRows(input({ packs, tab: "pack", query: "三件套" }));
    expect(shape(rows)).toEqual(["item:写周报"]);
  });
});

describe("capabilityMenuCounts", () => {
  it("各分类按过滤后的条数计，全部是总和", () => {
    expect(capabilityMenuCounts(input())).toEqual({
      all: 4,
      pack: 0,
      skill: 1,
      plugin: 1,
      mcp: 1,
      cli: 1,
    });
    expect(capabilityMenuCounts(input({ query: "g" }))).toEqual({
      all: 2,
      pack: 0,
      skill: 0,
      plugin: 0,
      mcp: 1,
      cli: 1,
    });
  });
});
