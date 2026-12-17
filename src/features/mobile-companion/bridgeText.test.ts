import { describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { approvalDetail } from "./bridgeApproval";
import {
  bracketed,
  clauseJoiner,
  colon,
  labeled,
  listJoiner,
  phoneText,
  quoted,
} from "./bridgeText";

const meta = (toolName: string, toolInput: Record<string, unknown>, extra = {}) => ({
  approvalId: "ap1",
  status: "pending",
  toolName,
  toolInput,
  ...extra,
});

const SKILL_SCRIPT = meta("skill", {
  action: "run_script",
  skill_name: "pdf",
  path: "scripts/split.py",
  argv: ["a.pdf"],
  network_hosts: ["api.x.com"],
  network_hosts_source: "declared",
});
const LOGIN_SHARING = meta("browser", { action: "set_login_sharing", enabled: false });
const CROSS_PROJECT = meta(
  "conversation",
  {
    title: "调研",
    message: "请调研 A",
    target_is_global: false,
    target_workspace_name: "Other",
    source_workspace_name: "Here",
    cross_project: true,
  },
  { kind: "conversation_create" },
);
const RISK_KEY = "permission.skillScript.localServicesRisk";

/** Skill 脚本卡的期望正文：每个固定词都按当前语言从 chat 文案键取，只有载荷里的值是字面量。 */
function skillScriptDetail(): string {
  const field = (key: string, value: string) => `${phoneText(key)}${colon()}${value}`;
  const from = phoneText("permission.skillScript.networkDeclared");
  const network = `${phoneText("permission.skillScript.networkAny")}${bracketed(`${from}${colon()}api.x.com`)}`;
  return [
    field("permission.skillScript.skill", "pdf"),
    field("permission.skillScript.path", "scripts/split.py"),
    field("permission.skillScript.runtime", "Python"),
    phoneText("permission.skillScript.timeout", { seconds: 60 }),
    field("permission.skillScript.network", network),
    phoneText(RISK_KEY),
    field("permission.skillScript.argv", '["a.pdf"]'),
  ].join("\n");
}

/** 网络范围、声明附注和风险行的文案都已解析（不是退回的 key），且风险行单独成行出现。 */
function expectSkillScriptCard(detail: string | undefined) {
  for (const key of [
    "permission.skillScript.networkAny",
    "permission.skillScript.networkDeclared",
    RISK_KEY,
  ]) {
    expect(phoneText(key)).not.toBe(key);
  }
  expect(detail).toBe(skillScriptDetail());
  expect(detail?.split("\n")).toContain(phoneText(RISK_KEY));
}

// 外部任务会话发起、没有任务标题的安装卡。
const EXTERNAL_INSTALL = meta(
  "mcp_install",
  { subject: "mcp", items: [{ name: "x" }], session_origin: { external: true } },
  { kind: "ability_install" },
);

// 放在最前：这时文案表还没初始化。
describe("phone text (uninitialized i18n)", () => {
  it("falls back to the key", () => {
    expect(phoneText("permission.skillScript.skill")).toBe("permission.skillScript.skill");
  });
});

describe("phone text (zh-CN)", () => {
  it("uses the chat copy and full-width punctuation", async () => {
    await initI18n("zh-CN");
    expect(phoneText("permission.skillScript.skill")).toBe("Skill");
    expect(phoneText("permission.skillScript.timeout", { seconds: 60 })).toBe("超时：60 秒");
    expect(colon()).toBe("：");
    expect(labeled("标签", "内容")).toBe("标签：内容");
    expect(labeled("标签", "")).toBe("标签");
    expect(quoted("标题")).toBe("「标题」");
    expect(quoted("")).toBe("");
    expect(bracketed("3 个文件")).toBe("（3 个文件）");
    expect(listJoiner()).toBe("、");
    expect(clauseJoiner()).toBe("；");
  });

  it("approval cards: every fixed word comes from the chat copy", () => {
    expectSkillScriptCard(approvalDetail(SKILL_SCRIPT).detail);
    expect(approvalDetail(LOGIN_SHARING).detail).toBe("关闭");
    expect(approvalDetail(CROSS_PROJECT).target).toBe("跨项目：Other");
    expect(approvalDetail(EXTERNAL_INSTALL).origin).toEqual({ external_issue: "外部任务会话" });
  });
});

describe("phone text (en-US)", () => {
  it("follows the desktop language, with half-width punctuation", async () => {
    await initI18n("en-US");
    expect(phoneText("permission.skillScript.path")).toBe("Script");
    expect(colon()).toBe(": ");
    expect(labeled("Label", "text")).toBe("Label: text");
    expect(quoted("Title")).toBe(' "Title"');
    expect(bracketed("3 files")).toBe(" (3 files)");
    expect(listJoiner()).toBe(", ");
    expect(clauseJoiner()).toBe("; ");
  });

  it("approval cards are sent in the desktop language", () => {
    expectSkillScriptCard(approvalDetail(SKILL_SCRIPT).detail);
    expect(approvalDetail(LOGIN_SHARING).detail).toBe("Off");
    expect(approvalDetail(CROSS_PROJECT).target).toBe("Another project: Other");
    expect(approvalDetail(EXTERNAL_INSTALL).origin).toEqual({
      external_issue: "External task session",
    });
  });
});
