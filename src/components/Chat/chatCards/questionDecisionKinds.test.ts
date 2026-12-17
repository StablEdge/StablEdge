import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { UserQuestionInputKind, UserQuestionSpec } from "../../../entities/chat/types";

// 同事分享的界面表会连带加载同事消息窗口（含 Markdown 渲染），node 环境下加载不了；这里只测注册表。
vi.mock("../../../flavor/teamShareViews", () => ({
  TEAM_SHARE_VIEWS: { AskShareConfirmCard: () => null, AskTaskDispatchConfirmCard: () => null },
}));

import {
  questionDecisionRegistry,
  renderSpecialQuestionCard,
  type QuestionCardInput,
} from "./questionDecisionKinds";

const ZH_CN_CHAT = JSON.parse(
  readFileSync(resolve("src/i18n/locales/zh-CN/chat.json"), "utf8"),
) as Record<string, string>;

function spec(patch: Partial<UserQuestionSpec>): UserQuestionSpec {
  return { id: "q1", question: "?", options: [], allowMultiple: false, ...patch };
}

function input(patch: Partial<UserQuestionSpec>): QuestionCardInput {
  return { questionId: "batch-1", onSubmit: vi.fn(), spec: spec(patch) };
}

describe("提问家族注册表", () => {
  it("优先级：插件接入 › 账号密码 › 授权 › 转发给同事 › 密钥录入 / 删除 › 处理同事任务 › 派待办给同事", () => {
    // 处理同事任务（同事三线 ②，用户 11-19 同意）排最后：sidecar 每次单发一题、不和别的提问同批；
    // 万一同批，账号密码、授权这类挡着 Agent 往下走的卡先出，同事任务的接受 / 验收可以等。
    expect(questionDecisionRegistry.kinds()).toEqual([
      "plugin_activation",
      "credential",
      "secret_env_token_grant",
      "secret_env_remote_grant",
      "share_confirm",
      "secret_env_delete",
      "secret_env",
      "task_action_confirm",
      "task_dispatch_confirm",
    ]);
  });

  it("每种卡都给了整卡组件，标题键在 zh-CN 里有文案", () => {
    for (const kind of questionDecisionRegistry.kinds()) {
      // 注册表里的 kind 就是 sidecar 的 input_kind。
      const inputKind = kind as UserQuestionInputKind;
      const entry = questionDecisionRegistry.pick([input({ inputKind })])?.entry;
      expect(entry?.kind, kind).toBe(kind);
      expect(entry?.Card, kind).toBeTruthy();
      expect(ZH_CN_CHAT[entry?.titleKey ?? ""], kind).toBeTruthy();
    }
  });

  it("同一批里出现多种时按注册顺序取，不按题目顺序", () => {
    const picked = questionDecisionRegistry.pick([
      input({ id: "a", inputKind: "secret_env", names: ["API_KEY"] }),
      input({ id: "b", inputKind: "credential", domain: "example.com" }),
    ]);
    expect(picked?.entry.kind).toBe("credential");
    expect(picked?.input.spec.id).toBe("b");
  });

  it("摘要：账号密码取域名，密钥取变量名，SSH 授权优先取主机", () => {
    const summaryOf = (patch: Partial<UserQuestionSpec>) => {
      const picked = questionDecisionRegistry.pick([input(patch)]);
      return picked?.entry.summary(picked.input);
    };
    expect(summaryOf({ inputKind: "credential", domain: "example.com" })).toBe("example.com");
    expect(summaryOf({ inputKind: "secret_env", names: ["A", "B"] })).toBe("A, B");
    expect(
      summaryOf({ inputKind: "secret_env_remote_grant", names: ["A"], host: "deploy@host:22" }),
    ).toBe("deploy@host:22");
  });

  it("普通提问认不出，落回 AskQuestionCard 的表单", () => {
    expect(
      renderSpecialQuestionCard([spec({ options: [{ label: "A" }] })], {
        questionId: "batch-1",
        onSubmit: vi.fn(),
      }),
    ).toBeNull();
  });
});
