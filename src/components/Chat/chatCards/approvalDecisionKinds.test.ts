// @vitest-environment jsdom
// 注册表的依赖链会带进 antd 的 x-markdown，node 环境下加载不了（桌面 S2 门禁报的 SyntaxError）。
import { readFileSync } from "node:fs";
import type { ReactElement } from "react";
import { CalendarClock, PackagePlus, Plug, TriangleAlert } from "../../../shared/ui/icons";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { decisionOutcomeKey, decisionTitleKey } from "../../../features/chat/decision-card";
import {
  APPROVAL_DECISION_KINDS,
  APPROVAL_KIND,
  approvalDecisionRegistry,
  approvalIcon,
  isSingleCallApproval,
  resolveApprovalKind,
} from "./approvalDecisionKinds";
import { approvalCategoryOf, type ApprovalCardInput } from "./approvalInput";
import { getToolDisplay } from "./toolDisplay";

const ZH_CN_CHAT = JSON.parse(
  readFileSync(resolve("src/i18n/locales/zh-CN/chat.json"), "utf8"),
) as Record<string, string>;

const INSTALL_INPUT = {
  kind: "ability_install",
  subject: "cli",
  preview_token: "tok-1",
  items: [{ name: "tsc", command: "npm", args: [], env_names: [], source: "npm", risk: [] }],
};

function input(patch: Partial<ApprovalCardInput>): ApprovalCardInput {
  return {
    approvalId: "a1",
    toolName: "some_tool",
    toolInput: {},
    status: "pending",
    approvalMode: "standard",
    turnWideAllowed: false,
    onApprove: vi.fn(),
    timing: { remainingSeconds: null, category: "other" },
    ...patch,
  };
}

const kindOf = (patch: Partial<ApprovalCardInput>) => resolveApprovalKind(input(patch)).kind;

describe("审批家族注册表", () => {
  it("优先级与原分派一致：专用卡在前，通用卡按正文分，最后兜底", () => {
    expect(approvalDecisionRegistry.kinds()).toEqual([
      "mcp_tool",
      "install",
      "schedule",
      "install_invalid",
      "file_edit",
      "rule_proposal",
      "skill_script",
      "memory",
      "knowledge",
      "conversation_create",
      "login_sharing",
      "skill",
      "shell",
      "generic",
    ]);
  });

  it("记忆、知识库、规则、登录共享的卡头用动词，不落到「工具确认」（12-01）", () => {
    for (const kind of [
      APPROVAL_KIND.RULE_PROPOSAL,
      APPROVAL_KIND.MEMORY,
      APPROVAL_KIND.KNOWLEDGE,
      APPROVAL_KIND.LOGIN_SHARING,
    ]) {
      const entry = APPROVAL_DECISION_KINDS.find((item) => item.kind === kind);
      expect(entry?.titleKey, kind).not.toBe("permission.generic");
    }
    const off = input({
      toolName: "browser",
      toolInput: { action: "set_login_sharing", enabled: false, reason: "用完了" },
    });
    const offEntry = resolveApprovalKind(off);
    expect(offEntry.kind).toBe(APPROVAL_KIND.LOGIN_SHARING);
    expect(ZH_CN_CHAT[decisionTitleKey(offEntry, off)]).toBe("关闭登录共享");
    expect(offEntry.summary(off)).toBe("用完了");
    // 别的浏览器动作仍走通用卡。
    expect(kindOf({ toolName: "browser", toolInput: { action: "click" } })).toBe(
      APPROVAL_KIND.GENERIC,
    );
    // 云盘写动作写「修改云盘」，摘要是文件 / 文件夹名。
    const drive = input({
      toolName: "knowledge",
      toolInput: { action: "drive_mkdir", name: "周报", parent_name: "根目录" },
    });
    const driveEntry = resolveApprovalKind(drive);
    expect(driveEntry.kind).toBe(APPROVAL_KIND.KNOWLEDGE);
    expect(ZH_CN_CHAT[decisionTitleKey(driveEntry, drive)]).toBe("修改云盘");
    expect(driveEntry.summary(drive)).toBe("周报");
  });

  it("摘要先取结构化字段：文件修改取路径，定时取标题，action_name 只兜底", () => {
    const edit = input({
      kind: "file_edit",
      toolName: "text_file",
      toolInput: { path: "src/a.ts", action_name: "修改文件：a.ts" },
    });
    expect(resolveApprovalKind(edit).summary(edit)).toBe("src/a.ts");
    const named = input({
      kind: "file_edit",
      toolName: "text_file",
      toolInput: { action_name: "改" },
    });
    expect(resolveApprovalKind(named).summary(named)).toBe("改");
  });

  it("按 kind / 工具名认卡", () => {
    const mcp = { server: "fs", tool: "write_file", choices: ["once", "deny"] };
    expect(kindOf({ kind: "mcp_tool", mcp })).toBe(APPROVAL_KIND.MCP_TOOL);
    expect(kindOf({ kind: "ability_install", toolInput: INSTALL_INPUT })).toBe(
      APPROVAL_KIND.INSTALL,
    );
    // 安装卡载荷坏了不退回通用卡，给只能拒绝的兜底卡。
    expect(kindOf({ kind: "ability_install", toolInput: { subject: "mcp" } })).toBe(
      APPROVAL_KIND.INSTALL_INVALID,
    );
    // MCP 载荷不完整时退回通用卡。
    expect(kindOf({ kind: "mcp_tool", mcp: {} })).toBe(APPROVAL_KIND.GENERIC);
    expect(kindOf({ toolName: "shell_execute", toolInput: { command: "ls" } })).toBe(
      APPROVAL_KIND.SHELL,
    );
    expect(kindOf({ toolName: "terminal", toolInput: { action: "execute" } })).toBe(
      APPROVAL_KIND.SHELL,
    );
    expect(kindOf({ toolName: "terminal", toolInput: { action: "read" } })).toBe(
      APPROVAL_KIND.GENERIC,
    );
    expect(kindOf({ toolName: "skill_install" })).toBe(APPROVAL_KIND.SKILL);
    expect(kindOf({ kind: "conversation_create", toolInput: { title: "T" } })).toBe(
      APPROVAL_KIND.CONVERSATION_CREATE,
    );
  });

  it("专用卡给整卡组件，通用卡（文件修改除外）给正文；标题键在 zh-CN 里都有文案", () => {
    const special = new Set<string>([
      APPROVAL_KIND.MCP_TOOL,
      APPROVAL_KIND.INSTALL,
      APPROVAL_KIND.SCHEDULE,
      APPROVAL_KIND.INSTALL_INVALID,
    ]);
    expect(APPROVAL_DECISION_KINDS.map((entry) => entry.kind)).toEqual(
      approvalDecisionRegistry.kinds(),
    );
    for (const entry of APPROVAL_DECISION_KINDS) {
      const { kind } = entry;
      expect(Boolean(entry.Card), kind).toBe(special.has(kind));
      if (!special.has(kind) && kind !== APPROVAL_KIND.FILE_EDIT) {
        expect(entry.Body, kind).toBeTruthy();
      }
      expect(ZH_CN_CHAT[entry.titleKey], kind).toBeTruthy();
    }
  });

  it("结局行：通用卡说做了什么（zh-CN 有文案），专用卡沿用卡头标题；除文件修改、定时外都能展开", () => {
    const special = new Set<string>([
      APPROVAL_KIND.MCP_TOOL,
      APPROVAL_KIND.INSTALL,
      APPROVAL_KIND.SCHEDULE,
      APPROVAL_KIND.INSTALL_INVALID,
    ]);
    const flat = new Set<string>([APPROVAL_KIND.FILE_EDIT, APPROVAL_KIND.SCHEDULE]);
    for (const entry of APPROVAL_DECISION_KINDS) {
      const { kind } = entry;
      expect(Boolean(entry.outcomeKey), kind).toBe(!special.has(kind));
      if (entry.outcomeKey) expect(ZH_CN_CHAT[entry.outcomeKey], kind).toBeTruthy();
      expect(Boolean(entry.Detail ?? entry.Body), kind).toBe(!flat.has(kind));
    }
    const shell = input({ toolName: "shell_execute", toolInput: { command: "ls" } });
    expect(ZH_CN_CHAT[decisionOutcomeKey(resolveApprovalKind(shell), shell)]).toBe("执行命令");
    const cli = input({ kind: "ability_install", toolInput: INSTALL_INPUT });
    expect(decisionOutcomeKey(resolveApprovalKind(cli), cli)).toBe("abilityInstall.title.cli");
  });

  it("安装卡按 subject 取标题", () => {
    const value = input({ kind: "ability_install", toolInput: INSTALL_INPUT });
    expect(decisionTitleKey(resolveApprovalKind(value), value)).toBe("abilityInstall.title.cli");
  });

  it("只能单次作答：single_call 或规则提案", () => {
    const generic = input({});
    expect(isSingleCallApproval(resolveApprovalKind(generic), generic)).toBe(false);
    const single = input({ approvalScope: "single_call" });
    expect(isSingleCallApproval(resolveApprovalKind(single), single)).toBe(true);
  });

  it("没给限时类别时按卡片推断", () => {
    expect(approvalCategoryOf(input({ toolName: "shell_execute" }))).toBe("shell");
    expect(approvalCategoryOf(input({ toolName: "skill_install" }))).toBe("install");
    expect(approvalCategoryOf(input({ sessionKey: "mcp_install" }))).toBe("install");
    expect(approvalCategoryOf(input({}))).toBe("other");
  });

  // UIUX S2 验收：注册表里的图标要和卡头同源，不引入界面上没有的新图标。
  it("专用卡登记的图标就是卡头的图标，通用卡不登记、随工具名走 getToolDisplay", () => {
    const fixed = Object.fromEntries(
      APPROVAL_DECISION_KINDS.filter((entry) => entry.icon).map((e) => [e.kind, e.icon]),
    );
    expect(fixed).toEqual({
      [APPROVAL_KIND.MCP_TOOL]: Plug,
      [APPROVAL_KIND.INSTALL]: PackagePlus,
      [APPROVAL_KIND.SCHEDULE]: CalendarClock,
      [APPROVAL_KIND.INSTALL_INVALID]: TriangleAlert,
    });
    for (const toolName of ["shell_execute", "memory", "office_pptx", "skill", "skill_install"]) {
      const value = input({ toolName });
      const icon = approvalIcon(resolveApprovalKind(value), value, 16) as ReactElement;
      expect(icon.type).toBe((getToolDisplay(toolName, 16).icon as ReactElement).type);
    }
  });
});
