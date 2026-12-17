// @vitest-environment jsdom
// 确认卡也走注册表后，依赖链会带进 antd 的 x-markdown，node 环境下加载不了（同 approvalDecisionKinds.test）。
import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../../entities/chat/types";
import { scheduleCardInput } from "../../../thread-schedule/__fixtures__/scheduleCardFixtures";
import { resolveRegisteredDecision } from "./registeredDecisionSegment";

function segment(segType: ChatSegment["segType"], metadata: Record<string, unknown>): ChatSegment {
  return {
    id: "seg-1",
    threadId: "t",
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType,
    content: "",
    metadata,
  };
}

const ask = (...questions: Record<string, unknown>[]) =>
  segment("ask_question", { questionId: "q-1", questions });

const permission = (toolName: string, toolInput: Record<string, unknown>, kind?: string) =>
  segment("tool_permission", { approvalId: "ap-1", toolName, toolInput, kind, status: "pending" });

describe("resolveRegisteredDecision", () => {
  it("登记过的提问卡：标题与摘要取注册表，和卡头一致", () => {
    expect(
      resolveRegisteredDecision(
        ask({ id: "1", question: "登录", inputKind: "credential", domain: "github.com" }),
      ),
    ).toEqual({ titleKey: "question.credential.title", summary: "github.com", navigable: true });
    expect(
      resolveRegisteredDecision(
        ask({ id: "1", question: "录入", inputKind: "secret_env", names: ["A", "B"] }),
      ),
    ).toMatchObject({ titleKey: "question.secretEnv.title", summary: "A, B" });
  });

  it("一批里有多种时按注册顺序挑（插件接入排在账号密码前）", () => {
    const picked = resolveRegisteredDecision(
      ask(
        { id: "1", question: "登录", inputKind: "credential", domain: "github.com" },
        { id: "2", question: "接入", inputKind: "plugin_activation", pluginName: "PC 控制" },
      ),
    );
    expect(picked).toMatchObject({
      titleKey: "question.pluginActivation.title",
      summary: "PC 控制",
    });
  });

  it("普通选项提问、缺 questions 的旧段、其他段都认不出，交给适配层", () => {
    expect(resolveRegisteredDecision(ask({ id: "1", question: "用哪个证书？" }))).toBeNull();
    expect(resolveRegisteredDecision(segment("ask_question", { question: "旧版" }))).toBeNull();
    expect(resolveRegisteredDecision(segment("assistant_final", {}))).toBeNull();
  });

  it("确认卡也走注册表：摘要取结构化字段，action_name 只兜底（12-01）", () => {
    // 定时：摘要是任务标题，不再是「登记定时任务：周报提醒」。
    expect(
      resolveRegisteredDecision(
        permission("schedule_create", scheduleCardInput(), "schedule_create"),
      ),
    ).toEqual({ titleKey: "thread_schedule.confirm.title", summary: "周报提醒", navigable: true });
    // 文件修改：取路径。
    expect(
      resolveRegisteredDecision(
        permission("text_file", { path: "src/a.ts", action_name: "修改 a.ts" }, "file_edit"),
      ),
    ).toMatchObject({ titleKey: "permission.fileEdit", summary: "src/a.ts" });
    // 命令：没有动作名时取命令原文，折成一行。
    expect(
      resolveRegisteredDecision(permission("shell_execute", { command: "npm run\n  build" })),
    ).toMatchObject({ titleKey: "permission.shell", summary: "npm run build" });
  });

  it("登录共享按开 / 关取动作词标题，不再落到「工具确认」", () => {
    expect(
      resolveRegisteredDecision(
        permission("browser", { action: "set_login_sharing", enabled: false, reason: "用完了" }),
      ),
    ).toMatchObject({ titleKey: "permission.loginSharing.off", summary: "用完了" });
    expect(
      resolveRegisteredDecision(
        permission("browser", { action: "set_login_sharing", enabled: true, reason: "要登录" }),
      ),
    ).toMatchObject({ titleKey: "permission.loginSharing.on" });
  });
});
