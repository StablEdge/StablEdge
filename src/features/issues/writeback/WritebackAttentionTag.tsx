/** 列表行标题旁的「回写没发出去」（Q175-D4）：只在这个任务最近一条回写发送失败时显示。 */
import { useTranslation } from "react-i18next";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { ISSUE_I18N_NS } from "../constants";
import { REPLY_TONE } from "../intake/constants";
import { WRITEBACK_FAILED_STATE, WRITEBACK_I18N_PREFIX } from "./constants";
import { useWritebackStore } from "./writebackStore";

export function WritebackAttentionTag({ issueId }: { issueId: string }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const failed = useWritebackStore((state) => state.attention[issueId] === WRITEBACK_FAILED_STATE);
  if (!failed) return null;
  return (
    <StatusTag tone={REPLY_TONE[WRITEBACK_FAILED_STATE]}>
      {t(`${WRITEBACK_I18N_PREFIX}.rowFailed`)}
    </StatusTag>
  );
}
