/**
 * 问题来源标注的纯逻辑：按 source_kind 与提问对话算出「本对话」「从对话标题」「… · 提问卡」等。
 * 文案键在这里集中，组件只负责翻译与点击跳转。
 */
import { THREAD_QUESTION_SOURCE_KIND } from "../../../../platform/threadQuestionCommands";
import type { KnownThreadQuestion } from "./questionApi";

export const QUESTION_SOURCE_I18N = {
  USER: "masterSlave.question.source.user",
  MASTER_AGENT: "masterSlave.question.source.masterAgent",
  SLAVE: "masterSlave.question.source.slave",
  SELF: "masterSlave.question.source.self",
  CARD: "masterSlave.question.source.card",
  CONFIRM: "masterSlave.question.source.confirm",
} as const;

/** 来源标注的结构化结果：`key` 是文案键，`title` 是要代入的对话标题（有则优先显示）。 */
export interface QuestionSourceLabel {
  key: string;
  title?: string;
  /** 是否为提问卡镜像：外层再套「… · 提问卡」。 */
  card: boolean;
  /** 是否为确认卡镜像：外层再套「… · 确认卡」。 */
  confirm?: boolean;
}

/** 来源对话的标题：优先问题里记下的 source_title，其次按对话列表取。 */
function sourceTitleOf(
  question: KnownThreadQuestion,
  titleOf: (threadId: string) => string,
): string | undefined {
  const title = (question.source_title ?? "").trim() || titleOf(question.source_thread_id).trim();
  return title || undefined;
}

/**
 * 一条问题的来源标注。`currentThreadId` 是表所在的对话（主对话）：
 * - user：维持「你记下的」；
 * - master_agent：提问对话就是当前对话时「本对话」，否则显示提问对话标题；
 * - slave_agent：从对话标题，取不到时「从对话」；
 * - agent_card：同上规则得出对话名后再加「· 提问卡」；
 * - agent_confirm：同上规则得出对话名后再加「· 确认卡」。
 */
export function questionSourceLabel(
  question: KnownThreadQuestion,
  currentThreadId: string,
  titleOf: (threadId: string) => string,
): QuestionSourceLabel {
  const self = question.source_thread_id === currentThreadId;
  switch (question.source_kind) {
    case THREAD_QUESTION_SOURCE_KIND.USER:
      return { key: QUESTION_SOURCE_I18N.USER, card: false };
    case THREAD_QUESTION_SOURCE_KIND.MASTER_AGENT:
      if (self) return { key: QUESTION_SOURCE_I18N.SELF, card: false };
      return {
        key: QUESTION_SOURCE_I18N.MASTER_AGENT,
        title: sourceTitleOf(question, titleOf),
        card: false,
      };
    case THREAD_QUESTION_SOURCE_KIND.SLAVE_AGENT:
      return {
        key: QUESTION_SOURCE_I18N.SLAVE,
        title: sourceTitleOf(question, titleOf),
        card: false,
      };
    case THREAD_QUESTION_SOURCE_KIND.AGENT_CARD:
      if (self) return { key: QUESTION_SOURCE_I18N.SELF, card: true };
      return {
        key: QUESTION_SOURCE_I18N.SLAVE,
        title: sourceTitleOf(question, titleOf),
        card: true,
      };
    case THREAD_QUESTION_SOURCE_KIND.AGENT_CONFIRM:
      if (self) return { key: QUESTION_SOURCE_I18N.SELF, card: false, confirm: true };
      return {
        key: QUESTION_SOURCE_I18N.SLAVE,
        title: sourceTitleOf(question, titleOf),
        card: false,
        confirm: true,
      };
  }
}

/** 按标注拼出最终文字：有标题用标题，否则用文案键；提问卡再套一层。 */
export function formatQuestionSource(
  label: QuestionSourceLabel,
  t: (key: string, params?: Record<string, string>) => string,
): string {
  const from = label.title ?? t(label.key);
  if (label.confirm) return t(QUESTION_SOURCE_I18N.CONFIRM, { from });
  return label.card ? t(QUESTION_SOURCE_I18N.CARD, { from }) : from;
}
