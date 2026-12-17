import { MessageSquare, MessageSquarePlus } from "../../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { ActionButton } from "../../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../../shared/ui/actionButtonConstants";
import { UnreadBadge } from "../../../../../shared/ui/UnreadBadge";
import {
  UNREAD_BADGE_PLACEMENT,
  UNREAD_BADGE_TONE,
} from "../../../../../shared/ui/unreadBadgeConstants";
import { PPTX_COMMENT_TEST_ID } from "./pptxCommentConstants";
import { usePptxComments } from "./pptxCommentsHook";

const ICON_SIZE = 14;
/** 与功能区其余各组之间的分隔线同款（OfficeRibbon 的 extraGroups 由传入方自带分隔线）。 */
const DIVIDER_CLASS = "mx-1 h-5 w-px bg-line";

/**
 * 功能区「批注」组（前面带分隔线）：新建批注（只读时不显示）、显示批注开关。
 * 文件里有批注时开关文字后挂红色计数角标（全文件批注串数），批注栏收起时也能看出有批注。
 */
export function PptxCommentRibbonGroup() {
  const { t } = useTranslation("editor");
  const ctx = usePptxComments();
  if (!ctx) return null;
  return (
    <>
      <div aria-hidden className={DIVIDER_CLASS} />
      <div
        role="group"
        aria-label={t("office.pptx.comments.group")}
        className="flex items-center gap-1"
      >
        {ctx.editing ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            disabled={ctx.editing.busy}
            icon={<MessageSquarePlus size={ICON_SIZE} aria-hidden />}
            // 不抢焦点：点按钮时画布选区还在，新批注放在选中对象旁。
            onMouseDown={(event) => event.preventDefault()}
            // 不把点击事件当成目标传进去：按当前页和当前选区新建。
            onClick={() => ctx.startComposing()}
          >
            {t("office.pptx.comments.new")}
          </ActionButton>
        ) : null}
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.GHOST}
          aria-pressed={ctx.visible}
          // 功能区窄到只显示图标时，文字靠悬停提示。
          title={t("office.pptx.comments.show")}
          icon={<MessageSquare size={ICON_SIZE} aria-hidden />}
          onClick={() => ctx.setVisible(!ctx.visible)}
          data-testid={PPTX_COMMENT_TEST_ID.SHOW_BUTTON}
          // 角标放在 trailing：功能区收成只显示图标时也看得出有批注。
          trailing={
            <UnreadBadge
              count={ctx.totalThreads}
              tone={UNREAD_BADGE_TONE.DANGER}
              placement={UNREAD_BADGE_PLACEMENT.INLINE}
              label={t("office.pptx.comments.badgeLabel", { count: ctx.totalThreads })}
              testId={PPTX_COMMENT_TEST_ID.COUNT_BADGE}
            />
          }
        >
          {t("office.pptx.comments.show")}
        </ActionButton>
      </div>
    </>
  );
}
