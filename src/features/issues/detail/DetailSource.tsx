/**
 * 任务详情右栏「来源」一行（待办历史，界面稿 5「详情里的来源」，用户 11-23 定）：
 * 外部渠道、同事、Agent 等和列表同一个来源标签（带 14px 图标，可回到原消息）；
 * 本人发起的列表里不画标签，详情里补一个灰色标签——手动建的写「手动」，选中文字、系统提醒这类写「本人」，前面是折纸燕子。
 */
import { useTranslation } from "react-i18next";
import type { IssueRecord, IssueSource } from "../../../generated/commands";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { ISSUE_I18N_NS } from "../constants";
import { SOURCE_TAG_TONE, type SourceTagKey } from "../list/filterConstants";
import { issueRow } from "../list/groupRows";
import { sourceTagOf } from "../list/issueFilter";
import { SourceIcon } from "../list/SourceIcon";
import { SourceTag } from "../list/SourceTag";
import {
  DETAIL_KEY,
  DETAIL_ROW_CLASS,
  DETAIL_ROW_LABEL_CLASS,
  DETAIL_ROW_VALUE_CLASS,
  DETAIL_TEST_ID,
} from "./detailConstants";

const MANUAL_SOURCE: IssueSource = "manual";
const SELF_TAG: SourceTagKey = "self";

export function DetailSource({ issue }: { issue: IssueRecord }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const tag = sourceTagOf(issue.source);
  if (!tag) return null;
  return (
    <div className={DETAIL_ROW_CLASS} data-testid={DETAIL_TEST_ID.source}>
      <span className={DETAIL_ROW_LABEL_CLASS}>{t(DETAIL_KEY.source)}</span>
      <span className={DETAIL_ROW_VALUE_CLASS}>
        {tag === SELF_TAG ? (
          <ToneTag tone={SOURCE_TAG_TONE[tag]}>
            <SourceIcon tag={tag} />
            {t(issue.source === MANUAL_SOURCE ? DETAIL_KEY.sourceManual : DETAIL_KEY.sourceSelf)}
          </ToneTag>
        ) : (
          <SourceTag row={issueRow(issue)} />
        )}
      </span>
    </div>
  );
}
