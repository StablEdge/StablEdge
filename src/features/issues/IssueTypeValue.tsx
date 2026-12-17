/** 任务类型的显示（Q175）：有类型用语义色标签，没有显示「—」。列表「类型」列与详情属性栏共用。 */
import { useTranslation } from "react-i18next";
import type { IssueType } from "../../generated/commands";
import { ToneTag } from "../../shared/ui/ToneTag";
import { ISSUE_I18N_NS } from "./constants";
import { ISSUE_TYPE_EMPTY, ISSUE_TYPE_I18N_PREFIX, ISSUE_TYPE_TONE } from "./list/columnConstants";

export function TypeValue({ type }: { type: IssueType | null }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (!type) return <span className="text-caption text-fg-subtle">{ISSUE_TYPE_EMPTY}</span>;
  return <ToneTag tone={ISSUE_TYPE_TONE[type]}>{t(`${ISSUE_TYPE_I18N_PREFIX}.${type}`)}</ToneTag>;
}
