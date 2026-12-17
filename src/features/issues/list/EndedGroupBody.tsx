/**
 * 已结束页签的组内容（待办历史 F6，界面稿 1）：按结束的日子分「今天 / 最近 7 天 / 更早」三段，
 * 每段一个可收起的小标题；一次画 `ENDED_PAGE_SIZE` 条，底部「再显示 50 条」接着往下加，不翻页码。
 * 分段和分批的纯逻辑在 `endedDays`；换页签时整组重新挂载，批数自然回到第一批。
 * 行里除了任务，还有派出未成的记录（F3b，`dispatchRecordRows`），按结束时间穿插。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import type { EndedRow } from "./dispatchRecordRows";
import {
  ENDED_KEY,
  ENDED_MORE_CLASS,
  ENDED_MORE_HINT_CLASS,
  ENDED_PAGE_SIZE,
  ENDED_TEST_ID,
} from "./endedConstants";
import { endedPage } from "./endedDays";
import { GroupSubSection } from "./GroupSubSection";

export interface EndedGroupBodyProps<R extends EndedRow> {
  rows: readonly R[];
  activeId: string | null;
  now: number;
  renderRow: (row: R) => ReactNode;
}

export function EndedGroupBody<R extends EndedRow>({
  rows,
  activeId,
  now,
  renderRow,
}: EndedGroupBodyProps<R>) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [limit, setLimit] = useState(ENDED_PAGE_SIZE);
  const page = endedPage(rows, limit, activeId, now);
  const left = page.total - page.shown;
  return (
    <>
      {page.bands.map((band) => (
        <GroupSubSection
          key={band.key}
          rows={band.rows}
          activeId={activeId}
          renderRow={renderRow}
          label={t(ENDED_KEY.band(band.key))}
          defaultOpen
          testId={ENDED_TEST_ID.band(band.key)}
          listTestId={ENDED_TEST_ID.bandList(band.key)}
        />
      ))}
      {left > 0 && (
        <button
          type="button"
          data-testid={ENDED_TEST_ID.more}
          onClick={() => setLimit(page.shown + ENDED_PAGE_SIZE)}
          className={ENDED_MORE_CLASS}
        >
          {t(ENDED_KEY.more, { count: Math.min(left, ENDED_PAGE_SIZE) })}
          <span className={ENDED_MORE_HINT_CLASS}>
            {t(ENDED_KEY.moreHint, { total: page.total, shown: page.shown })}
          </span>
        </button>
      )}
    </>
  );
}
