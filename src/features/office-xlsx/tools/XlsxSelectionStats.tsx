/**
 * 底栏的选区统计（0.4.5.x，批 3）：放在工作表标签和缩放控件之间，显示平均值、计数、求和（规则见 selectionStats）。
 * - 经 query{kind:"stats"} 取；选区变化后 150 ms 防抖，旧请求的回包丢掉；编辑后（session.rev 变）重查。
 * - 选区变化期间先留着上一次的数，回包到了再换，免得拖选时闪；变成单格 / 选中对象时立即清掉。
 * - 只在可编辑视图挂（只读入口只取一次布局，宿主不挂这个组件）。
 * - visibleRows 是当前表筛选后的可见行（useXlsxFilter 给，没有筛选时 null），筛掉的行按 statsQuery 切掉。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { XlsxSpan, XlsxStatsResult } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import { formatStatNumber, statsQuery, statsView, XLSX_STATS_DEBOUNCE_MS } from "./selectionStats";

export const XLSX_STATS_TEXT = {
  LABEL: "office.xlsxCanvas.stats.label",
  AVERAGE: "office.xlsxCanvas.stats.average",
  COUNT: "office.xlsxCanvas.stats.count",
  SUM: "office.xlsxCanvas.stats.sum",
} as const;

export function useXlsxSelectionStats(
  session: XlsxSessionHandle,
  sheetId: string,
  selection: XlsxSelection | null,
  visibleRows: readonly XlsxSpan[] | null = null,
): XlsxStatsResult | null {
  const [stats, setStats] = useState<XlsxStatsResult | null>(null);
  const planned = statsQuery(sheetId, selection, visibleRows);
  const rangesKey = planned ? JSON.stringify(planned.ranges) : "";
  const rev = session.rev;
  useEffect(() => {
    if (!rangesKey) {
      setStats(null);
      return undefined;
    }
    let alive = true;
    const timer = setTimeout(() => {
      const query = { kind: "stats" as const, sheetId, ranges: JSON.parse(rangesKey) };
      session
        .query(query)
        .then((result) => {
          if (alive) setStats(result.kind === "stats" ? result : null);
        })
        .catch(() => {
          if (alive) setStats(null);
        });
    }, XLSX_STATS_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [session, sheetId, rangesKey, rev]);
  return stats;
}

export function XlsxSelectionStats({
  session,
  sheetId,
  selection,
  visibleRows = null,
}: {
  session: XlsxSessionHandle;
  sheetId: string;
  selection: XlsxSelection | null;
  visibleRows?: readonly XlsxSpan[] | null;
}) {
  const { t, i18n } = useTranslation("editor");
  const view = statsView(useXlsxSelectionStats(session, sheetId, selection, visibleRows));
  if (!view) return null;
  const format = (value: number) => formatStatNumber(value, i18n.language);
  return (
    <div
      role="status"
      aria-label={t(XLSX_STATS_TEXT.LABEL)}
      data-xlsx-selection-stats=""
      className="flex min-w-0 shrink items-center gap-3 truncate px-2 text-caption tabular-nums text-fg-secondary"
    >
      {view.average !== null ? (
        <span>{t(XLSX_STATS_TEXT.AVERAGE, { value: format(view.average) })}</span>
      ) : null}
      <span>{t(XLSX_STATS_TEXT.COUNT, { value: format(view.count) })}</span>
      {view.sum !== null ? (
        <span>{t(XLSX_STATS_TEXT.SUM, { value: format(view.sum) })}</span>
      ) : null}
    </div>
  );
}
