import { CirclePause, Play } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { HARNESS_STOP_KIND, type StoredPlan } from "../../../entities/chat/types";
import { DecisionCard } from "../../../features/chat/decision-card";
import {
  CHAT_BLOCK_BODY_PAD_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";

/** 卡片挂在消息流底部、与消息列同宽居中。 */
const HARNESS_INTERRUPTED_LAYOUT_CLASS = "mx-auto mb-3 w-[calc(100%_-_3rem)] max-w-chat";

/**
 * Complex 任务续跑卡（统一卡片 S6：借 DecisionCard 外壳，不进注册表、不进待确定）。
 * 卡头、状态标签、底栏由外壳摆放；正文和「继续 / 放弃」的回调不变。
 */
export function HarnessInterruptedCard({
  plan,
  busy,
  onResume,
  onAbandon,
}: {
  plan: StoredPlan;
  busy: boolean;
  onResume: () => void;
  onAbandon: () => void;
}) {
  const { t } = useTranslation("chat");
  const runtime = plan.harnessResume;
  if (!runtime?.resumable || !runtime.interrupted || busy) return null;
  const current = plan.todos[runtime.currentTodoIndex];
  // 只有确切的中断信号（出错 / 用户停止 / 中途退出）才说「已中断」；正常结束本轮是在等用户回复。
  const interrupted = runtime.stopKind === HARNESS_STOP_KIND.INTERRUPTED;
  return (
    <DecisionCard
      testId="harness-interrupted-card"
      className={HARNESS_INTERRUPTED_LAYOUT_CLASS}
      icon={<CirclePause size={CHAT_BLOCK_ICON_SIZE} />}
      title={t(interrupted ? "harness.resume.title" : "harness.resume.pausedTitle")}
      status={interrupted ? "interrupted" : "waiting"}
      actions={
        <>
          <button type="button" onClick={onResume} className={CHAT_BUTTON_PRIMARY_CLASS}>
            <Play size={CHAT_BUTTON_ICON_SIZE} />
            {t("harness.resume.continue")}
          </button>
          <button type="button" onClick={onAbandon} className={CHAT_BUTTON_GHOST_CLASS}>
            {t("harness.resume.abandon")}
          </button>
        </>
      }
    >
      <div className={`${CHAT_BLOCK_BODY_PAD_CLASS} text-caption text-fg-muted`}>
        {t("harness.resume.description", {
          todo: current?.content || t("harness.resume.currentTodo"),
        })}
      </div>
    </DecisionCard>
  );
}
