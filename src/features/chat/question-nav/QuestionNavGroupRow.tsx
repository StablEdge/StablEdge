/**
 * 连续来源行合成的组行：「↘ 来信 ×N」，点击展开 / 收起。收起时组内有当前项则组行带
 * `is-active`；展开后组行留在组首上方，组内各行照常渲染。props 是数字、布尔与稳定回调，
 * memo 后组外的当前项变化、悬停都不重渲它。
 */
import { memo } from "react";
import { useTranslation } from "react-i18next";
import type { QuestionNavRowCallbacks } from "./QuestionNavRow";
import {
  NAV_GROUP_LABEL_KEY,
  NAV_GROUP_TEST_ID,
  NAV_GROUP_TIP_KEY,
  NAV_GROUP_TONE,
  type NavGroupTone,
} from "./navVirtualConstants";

/** 刻度沿用来源行的形状：混合组按来信画空心圆，定时与其它系统轮一样画实心菱形。 */
const TONE_CLASS: Record<NavGroupTone, string> = {
  [NAV_GROUP_TONE.PEER]: "is-peer",
  [NAV_GROUP_TONE.SUBAGENT]: "is-subagent",
  [NAV_GROUP_TONE.SCHEDULE]: "is-subagent",
  [NAV_GROUP_TONE.MIXED]: "is-peer",
};

export interface QuestionNavGroupRowProps {
  /** 组首问题的 turnId（展开状态按它记）。 */
  groupId: string;
  count: number;
  tone: NavGroupTone;
  expanded: boolean;
  active: boolean;
  /** 引用稳定；带上当前展开态，由调用方取反。 */
  onToggle: (groupId: string, expanded: boolean) => void;
  onHover: QuestionNavRowCallbacks["onHover"];
}

export const QuestionNavGroupRow = memo(function QuestionNavGroupRow({
  groupId,
  count,
  tone,
  expanded,
  active,
  onToggle,
  onHover,
}: QuestionNavGroupRowProps) {
  const { t } = useTranslation("chat");
  const label = t(NAV_GROUP_LABEL_KEY[tone], { n: count });
  const tip = t(expanded ? NAV_GROUP_TIP_KEY.COLLAPSE : NAV_GROUP_TIP_KEY.EXPAND, { n: count });
  return (
    <button
      type="button"
      data-testid={NAV_GROUP_TEST_ID}
      data-source={tone}
      aria-expanded={expanded}
      aria-label={`${label} ${tip}`}
      className={`sd-questionNav-item sd-questionNav-group ${TONE_CLASS[tone]}${active ? " is-active" : ""}`}
      onClick={() => onToggle(groupId, expanded)}
      onMouseEnter={(event) => onHover(tip, event.currentTarget)}
    >
      <span className="sd-questionNav-label">{label}</span>
      <span className="sd-questionNav-tick" aria-hidden />
    </button>
  );
});
