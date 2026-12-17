/** 子代理标签里一条插话的标记：「运行中补充 · 来自用户 / 主代理」，与普通任务消息区分。 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SUBAGENT_SOURCE_USER } from "../../stores/streamHandlers/streamSubagentDialog";
import { CHAT_ORIGIN_LABEL_GAP_CLASS } from "../chat/render-window/chatSpacing";

export function SubagentSteerFrame({ source, children }: { source: string; children: ReactNode }) {
  const { t } = useTranslation("chat");
  const from =
    source === SUBAGENT_SOURCE_USER ? t("worker.dialog.fromUser") : t("worker.dialog.fromMain");
  return (
    <div data-testid="subagent-steer" className={`flex flex-col ${CHAT_ORIGIN_LABEL_GAP_CLASS}`}>
      <span className="self-end text-micro text-fg-subtle">
        {t("worker.dialog.steerLabel", { from })}
      </span>
      {children}
    </div>
  );
}
