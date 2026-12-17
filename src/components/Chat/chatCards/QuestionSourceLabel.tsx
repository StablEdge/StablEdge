import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bot } from "../../../shared/ui/icons";
import { QUESTION_SOURCE_KIND, type QuestionSource } from "../../../entities/chat/questionSource";
import { CHAT_BUTTON_ICON_SIZE } from "../../../features/chat/surface/chatSurfaceStyles";

const SOURCE_LABEL_KEY = {
  [QUESTION_SOURCE_KIND.SUBAGENT]: "question.source.subagent",
  [QUESTION_SOURCE_KIND.TEAM_MEMBER]: "question.source.teamMember",
} as const;

/** 「来自子代理 xxx」：子代理 / Team 成员发出、显示在父对话里的提问卡上方的来源标注。 */
export function QuestionSourceLabel({ source }: { source: QuestionSource }) {
  const { t } = useTranslation("chat");
  return (
    <div
      data-testid="question-source"
      className="inline-flex items-center gap-1 px-1 text-micro text-fg-subtle"
    >
      <Bot size={CHAT_BUTTON_ICON_SIZE} aria-hidden="true" />
      {t(SOURCE_LABEL_KEY[source.kind], { name: source.name || source.workerId })}
    </div>
  );
}

/** 有来源时在卡片上方加标注；没有来源（父对话自己的提问）原样渲染卡片，不多包一层。 */
export function QuestionSourceFrame({
  source,
  children,
}: {
  source: QuestionSource | undefined;
  children: ReactNode;
}) {
  if (!source) return <>{children}</>;
  return (
    <div className="flex flex-col gap-1">
      <QuestionSourceLabel source={source} />
      {children}
    </div>
  );
}
