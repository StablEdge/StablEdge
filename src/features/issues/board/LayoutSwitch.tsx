/**
 * 页头的「列表 / 看板」切换（设计稿：分段控件，图标 + 文字）。和视图页签同一套分段样式，
 * 但不是页签（role=tab 留给三个视图），用一组按下 / 抬起的按钮。没选过时两个都不按下。
 */
import { useTranslation } from "react-i18next";
import {
  PAGE_SEGMENTED_CLASS,
  PAGE_SEGMENT_ACTIVE_CLASS,
  PAGE_SEGMENT_BASE_CLASS,
  PAGE_SEGMENT_IDLE_CLASS,
} from "../../../shared/ui/pageHeaderStyles";
import { ISSUE_I18N_NS } from "../constants";
import { BOARD_I18N_PREFIX, LAYOUT_ICON } from "./constants";
import { useIssuesLayoutStore, type IssuesLayout } from "./layoutStore";

const P = BOARD_I18N_PREFIX;
const ICON_SIZE = 14;

/** 切换里的顺序同设计稿：列表在前。 */
const SWITCH_ORDER: readonly IssuesLayout[] = ["list", "board"];

export function LayoutSwitch() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const layout = useIssuesLayoutStore((state) => state.layout);
  const setLayout = useIssuesLayoutStore((state) => state.setLayout);
  return (
    <div
      role="group"
      aria-label={t(`${P}.layout.label`)}
      className={PAGE_SEGMENTED_CLASS}
      data-testid="issues-layout-switch"
    >
      {SWITCH_ORDER.map((id) => {
        const Icon = LAYOUT_ICON[id];
        const on = layout === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            data-layout={id}
            onClick={() => setLayout(id)}
            className={`${PAGE_SEGMENT_BASE_CLASS} gap-1.5 ${
              on ? PAGE_SEGMENT_ACTIVE_CLASS : PAGE_SEGMENT_IDLE_CLASS
            }`}
          >
            <Icon size={ICON_SIZE} aria-hidden />
            {t(`${P}.layout.${id}`)}
          </button>
        );
      })}
    </div>
  );
}
