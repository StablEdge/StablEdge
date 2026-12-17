import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isConfirmMirror,
  isNavMirror,
  mirrorIcon,
  mirrorOutcomeKey,
  mirrorState,
  mirrorStateKey,
  mirrorSummary,
  mirrorTitleKey,
  mirrorTone,
} from "./mirrorModel";
import { makeMirror, makeQuestion } from "./questionTestFixtures";

/** 面板用 `chat` 命名空间翻译标题键。 */
function chatLocale(locale: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(`src/i18n/locales/${locale}/chat.json`), "utf8"));
}
const CHAT_LOCALES = [chatLocale("zh-CN"), chatLocale("en-US")];

const card = (patch: Parameters<typeof makeMirror>[0] = {}) =>
  makeMirror({ source_kind: "agent_card", card_kind: "credential", title: "credential", ...patch });

describe("mirrorModel", () => {
  it("八种结局对应的状态、标签与色调", () => {
    const cases = [
      [makeMirror(), "pending", "tool.status.pending", "wait"],
      [card(), "pending", "decision.status.waiting", "wait"],
      [
        makeMirror({ status: "delivered", answer_option: "approved" }),
        "approved",
        "masterSlave.question.mirror.state.approved",
        "ok",
      ],
      [
        makeMirror({ status: "delivered", answer_option: "rejected" }),
        "rejected",
        "tool.status.denied",
        "off",
      ],
      [
        card({ status: "delivered", answer_option: "answered" }),
        "answered",
        "question.answered",
        "ok",
      ],
      [card({ status: "delivered", answer_option: "saved" }), "saved", "tool.status.saved", "ok"],
      [
        makeMirror({ status: "void", void_by: "system", void_reason: "card_timeout" }),
        "expired",
        "masterSlave.question.mirror.state.expired",
        "off",
      ],
      [
        makeMirror({ status: "void", void_by: "system", void_reason: "turn_interrupted" }),
        "void",
        "masterSlave.question.state.void",
        "off",
      ],
      [
        makeMirror({ status: "void", void_by: "system", void_reason: "card_cancelled" }),
        "void",
        "masterSlave.question.state.void",
        "off",
      ],
      [
        card({ status: "void", void_by: "system", void_reason: "frontend_unsupported" }),
        "unsupported",
        "masterSlave.question.mirror.state.unsupported",
        "off",
      ],
    ] as const;
    for (const [question, state, key, tone] of cases) {
      expect(mirrorState(question)).toBe(state);
      expect(mirrorStateKey(question)).toBe(key);
      expect(mirrorTone(mirrorState(question))).toBe(tone);
    }
    expect(mirrorOutcomeKey("expired")).toBe("masterSlave.question.mirror.outcome.expired");
    // 终端不支持：状态标签与结局说明两个键中英文都有。
    const unsupportedKeys = [
      "masterSlave.question.mirror.state.unsupported",
      mirrorOutcomeKey("unsupported"),
    ];
    for (const key of unsupportedKeys) {
      for (const messages of CHAT_LOCALES) expect(messages[key], key).toBeTruthy();
    }
    // 已送达但结局未知的旧数据按「已回答」处理。
    expect(mirrorState(card({ status: "delivered", answer_option: null }))).toBe("answered");
  });

  it("卡片标题：确认卡按工具名，其余按 input_kind，再按 card_kind 兜底", () => {
    expect(mirrorTitleKey(makeMirror())).toBe("permission.shell");
    expect(mirrorTitleKey(makeMirror({ title: "file_modify" }))).toBe("permission.fileEdit");
    expect(mirrorTitleKey(makeMirror({ title: "skill_install" }))).toBe("permission.skill");
    expect(mirrorTitleKey(makeMirror({ title: "conversation" }))).toBe(
      "permission.conversationCreate",
    );
    expect(mirrorTitleKey(makeMirror({ title: "mcp_call" }))).toBe("permission.generic");
    // 定时、安装、规则提案：复用对话卡上已有的键，不再落到「工具确认」。
    const confirmTitles = [
      ["schedule_create", "thread_schedule.confirm.title"],
      ["mcp_install", "abilityInstall.title.mcp"],
      ["cli_install", "abilityInstall.title.cli"],
      ["rule_proposal", "permission.outcome.ruleProposal"],
      // 12-01：记忆、知识库也用动作词标题。
      ["memory", "permission.outcome.memory"],
      ["knowledge", "permission.outcome.knowledge"],
    ] as const;
    for (const [title, key] of confirmTitles) {
      expect(mirrorTitleKey(makeMirror({ title })), title).toBe(key);
      for (const messages of CHAT_LOCALES) expect(messages[key], key).toBeTruthy();
    }
    expect(mirrorTitleKey(card())).toBe("question.credential.title");
    expect(mirrorTitleKey(card({ card_kind: "secret_env", title: "secret_env_delete" }))).toBe(
      "question.secretEnv.deleteTitle",
    );
    expect(mirrorTitleKey(card({ card_kind: "secret_env", title: "secret_env_token_grant" }))).toBe(
      "question.tokenGrant.title",
    );
    expect(mirrorTitleKey(card({ card_kind: "share", title: "share_confirm" }))).toBe(
      "masterSlave.question.mirror.title.share",
    );
    expect(mirrorTitleKey(card({ card_kind: "login_state", title: "login_state" }))).toBe(
      "masterSlave.question.mirror.title.loginState",
    );
    expect(mirrorTitleKey(card({ card_kind: "secret_env", title: "unknown" }))).toBe(
      "question.secretEnv.title",
    );
    // 插件接入卡：与对话里的接入卡同一个标题键；title 认不出时按 card_kind 兜底。
    const plugin = card({ card_kind: "plugin_activation", title: "plugin_activation" });
    expect(mirrorTitleKey(plugin)).toBe("question.pluginActivation.title");
    expect(mirrorTitleKey(card({ card_kind: "plugin_activation", title: "unknown" }))).toBe(
      "question.pluginActivation.title",
    );
    expect(isConfirmMirror(plugin)).toBe(false);
    expect(isNavMirror(plugin)).toBe(false);
  });

  it("四类图标：工具图标 / 钥匙 / 插件 / 提问", () => {
    expect(mirrorIcon(makeMirror())).toEqual({ kind: "tool", toolName: "shell_execute" });
    expect(mirrorIcon(card())).toEqual({ kind: "key" });
    expect(mirrorIcon(card({ card_kind: "secret_env" }))).toEqual({ kind: "key" });
    expect(mirrorIcon(card({ card_kind: "login_state" }))).toEqual({ kind: "ask" });
    expect(mirrorIcon(card({ card_kind: "share" }))).toEqual({ kind: "ask" });
    expect(mirrorIcon(card({ card_kind: "plugin_activation" }))).toEqual({ kind: "plugin" });
  });

  it("确认卡判定、摘要与导航条口径", () => {
    expect(isConfirmMirror(makeMirror())).toBe(true);
    expect(isConfirmMirror(makeMirror({ card_kind: null }))).toBe(true);
    expect(isConfirmMirror(card())).toBe(false);
    expect(mirrorSummary(makeMirror({ source_excerpt: "  运行单元测试 " }))).toBe("运行单元测试");
    expect(mirrorSummary(makeMirror({ source_excerpt: null }))).toBe("");
    expect(isNavMirror(makeMirror())).toBe(true);
    expect(isNavMirror(card())).toBe(true);
    expect(isNavMirror(card({ card_kind: "secret_env" }))).toBe(true);
    expect(isNavMirror(card({ card_kind: "login_state" }))).toBe(false);
    expect(isNavMirror(card({ card_kind: "share" }))).toBe(false);
    expect(isNavMirror(makeMirror({ status: "delivered", answer_option: "approved" }))).toBe(false);
    expect(isNavMirror(makeQuestion())).toBe(false);
  });
});
