import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { CHAT_BUTTON_GHOST_CLASS } from "../../surface/chatSurfaceStyles";
import { useDecisionNavigator } from "../../decision-card/useDecisionNavigator";
import { dedupeSummary } from "../../decision-card/dedupeSummary";
import type { KnownThreadQuestion } from "./questionApi";
import { isNavMirror, mirrorSummary, mirrorTitleKey } from "./mirrorModel";
import { revealMirror } from "./mirrorReveal";
import { MIRROR_TEXT_SEPARATOR, NAV_I18N } from "./mirrorConstants";
import {
  NAV_BODY_CLASS,
  NAV_CURRENT_CLASS,
  NAV_CURRENT_TITLE_CLASS,
  NAV_HEAD_CLASS,
  NAV_POSITION_CLASS,
  NAV_STRIP_CLASS,
  NAV_TITLE_CLASS,
} from "./mirrorStyles";

/** 定位是异步的（可能要切对话、补页），导航不等结果。 */
function revealNavMirror(question: KnownThreadQuestion): void {
  void revealMirror(question);
}

/**
 * 「依次定位、逐条确认」导航条（方案 §7.3.2）：只列待处理的确认卡与账号 / 密钥卡，按创建时间排序；
 * 上一条 / 下一条定位并高亮对话里的原卡。卡在对话里处理完、镜像结算后，自动指向并定位下一张。
 * 纯定位，没有批准或拒绝按钮。
 */
export function ApprovalNavStrip({ questions }: { questions: readonly KnownThreadQuestion[] }) {
  const { t } = useTranslation("chat");
  const cards = useMemo(
    () => questions.filter(isNavMirror).sort((a, b) => a.created_at_ms - b.created_at_ms),
    [questions],
  );
  const { current, index, count, go } = useDecisionNavigator(cards, revealNavMirror);

  if (!current) return null;
  const title = t(mirrorTitleKey(current));
  const summary = dedupeSummary(title, mirrorSummary(current));

  return (
    <div className={NAV_STRIP_CLASS} data-testid="approval-nav" role="navigation">
      <div className={NAV_HEAD_CLASS}>
        <span className={NAV_TITLE_CLASS}>{t(NAV_I18N.TITLE, { count })}</span>
        <span className={NAV_POSITION_CLASS} data-testid="approval-nav-position">
          {t(NAV_I18N.POSITION, { index: index + 1, count })}
        </span>
      </div>
      <div className={NAV_BODY_CLASS}>
        <span className={NAV_CURRENT_CLASS} data-testid="approval-nav-current">
          {summary}
          <span className={NAV_CURRENT_TITLE_CLASS}>
            {summary ? MIRROR_TEXT_SEPARATOR : null}
            {title}
          </span>
        </span>
        <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={() => go(-1)}>
          {t(NAV_I18N.PREV)}
        </button>
        <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={() => go(1)}>
          {t(NAV_I18N.NEXT)}
        </button>
      </div>
    </div>
  );
}
