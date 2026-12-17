import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS, ISSUE_NORMAL_TEXT_CLASS, ISSUE_URGENT_TEXT_CLASS } from "./constants";
import { PriorityGlyph } from "./IssueGlyphs";
import { isHighPriority, priorityLabelKey } from "./issuePriority";

export interface PriorityLabelProps {
  priority: number;
}

/** 优先级：图标 + 文字，高档文字暖红色。 */
export function PriorityLabel({ priority }: PriorityLabelProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const urgent = isHighPriority(priority);
  return (
    <span
      className={`flex items-center gap-1.5 text-caption ${
        urgent ? ISSUE_URGENT_TEXT_CLASS : ISSUE_NORMAL_TEXT_CLASS
      }`}
    >
      <PriorityGlyph priority={priority} />
      {t(priorityLabelKey(priority))}
    </span>
  );
}
