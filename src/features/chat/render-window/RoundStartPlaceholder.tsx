/**
 * 占位条：已加载窗口的首轮从中间开始（起点在更早的页里），顶上画一条与精简条同高的虚线条，
 * 说明起点在哪，右侧「加载起点 ↑」把起点补回来。虚线描边是唯一的装饰，一看就知道不是真起点；
 * 描边用 outline 画，不占盒子高度，与单行用户气泡同高。
 */
import { ArrowUp, History } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { NOTICE_ICON_SIZE } from "../../../shared/ui/NoticeStrip";
import { NOTICE_ROW_STRUT } from "../../../shared/ui/noticeStripConstants";
import { ROUND_START_STATE, useRoundStartLoader } from "./useRoundStartLoader";

export interface RoundStartPlaceholderProps {
  threadId: string | null;
}

/** 文字按钮的上下内边距用负外边距抵掉，不把单行条撑高。 */
const ACTION_CLASS =
  "-my-1 flex shrink-0 items-center gap-1 rounded px-2 py-1 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus";

export function RoundStartPlaceholder({ threadId }: RoundStartPlaceholderProps) {
  const { t } = useTranslation("chat");
  const { state, load } = useRoundStartLoader(threadId);
  const failed = state === ROUND_START_STATE.ERROR;
  const onLoad = () => {
    void load();
  };
  return (
    <div
      data-testid="round-start-placeholder"
      data-state={state}
      className="flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-surface px-5 py-3 leading-relaxed text-caption text-fg-subtle outline-dashed outline-1 -outline-offset-1 outline-line-strong"
    >
      <span aria-hidden className="invisible w-0 shrink-0">
        {NOTICE_ROW_STRUT}
      </span>
      <History size={NOTICE_ICON_SIZE} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {failed ? t("message.roundStart.failed") : t("message.roundStart.missing")}
      </span>
      {state === ROUND_START_STATE.LOADING ? (
        <span role="status" data-testid="round-start-loading" className="shrink-0 px-2">
          {t("message.roundStart.loading")}
        </span>
      ) : (
        <button
          type="button"
          data-testid="round-start-load"
          onClick={onLoad}
          className={ACTION_CLASS}
        >
          {failed ? t("message.roundStart.retry") : t("message.roundStart.load")}
          {failed ? null : <ArrowUp size={NOTICE_ICON_SIZE} className="shrink-0" />}
        </button>
      )}
    </div>
  );
}
