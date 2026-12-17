/**
 * 图表块主体（懒加载 chunk，不含图表库）：解析一次并缓存 → 成功显示图 / 表切换与导出，
 * 失败时退回表格加一行提示，取不到表格就显示原代码块加提示。不调模型修复。
 */
import { useMemo, useState, type ReactNode } from "react";
import { Download, Image as ImageIcon } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { SegmentedChoice } from "../../../shared/ui/SegmentedChoice";
import { selectIsDark, useThemeStore } from "../../../stores/themeStore";
import { TABLE_TOOLBAR_ICON_SIZE } from "../markdown-table/constants";
import { TABLE_CARD_CLASS, TABLE_FRAME_CLASS } from "../markdown-table/tableClasses";
import { ChartCanvas } from "./ChartCanvas";
import type { ChartRendererHandle } from "./chartRenderer";
import type { ChartSpec } from "./chartSpec";
import { downloadChartCsv, downloadChartPng } from "./chartExport";
import { chartSpecToTable } from "./chartTable";
import { ChartTableView } from "./ChartTableView";
import { CHART_ERROR_I18N, CHART_HEIGHT_PX, type ChartErrorCode } from "./constants";
import { parseChartSource } from "./parseChartSource";

type ChartMode = "chart" | "table";

const TOOL_BUTTON_CLASS =
  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";

export function ChartErrorNote({ code }: { code: ChartErrorCode }) {
  const { t } = useTranslation("chat");
  return (
    <div role="note" className="mt-1 text-caption text-warning">
      {t(CHART_ERROR_I18N[code])}
    </div>
  );
}

function ChartToolbar({
  mode,
  onMode,
  spec,
  handle,
}: {
  mode: ChartMode;
  onMode: (mode: ChartMode) => void;
  spec: ChartSpec;
  handle: ChartRendererHandle | null;
}) {
  const { t } = useTranslation("chat");
  const options = [
    { value: "chart" as const, label: t("chart.view.chart") },
    { value: "table" as const, label: t("chart.view.table") },
  ];
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line px-2 py-1 text-caption">
      <SegmentedChoice
        compact
        value={mode}
        options={options}
        onChange={onMode}
        ariaLabel={t("chart.view.label")}
      />
      <div className="flex items-center gap-1">
        {mode === "chart" ? (
          <button
            type="button"
            className={TOOL_BUTTON_CLASS}
            disabled={!handle}
            onClick={() => handle && void downloadChartPng(handle)}
          >
            <ImageIcon size={TABLE_TOOLBAR_ICON_SIZE} />
            <span>{t("chart.exportPng")}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={TOOL_BUTTON_CLASS}
          onClick={() => void downloadChartCsv(spec)}
        >
          <Download size={TABLE_TOOLBAR_ICON_SIZE} />
          <span>{t("chart.exportCsv")}</span>
        </button>
      </div>
    </div>
  );
}

function ChartCard({ spec }: { spec: ChartSpec }) {
  const [mode, setMode] = useState<ChartMode>("chart");
  const [handle, setHandle] = useState<ChartRendererHandle | null>(null);
  const isDark = useThemeStore(selectIsDark);
  const table = useMemo(() => chartSpecToTable(spec), [spec]);
  return (
    <div className={TABLE_CARD_CLASS} data-testid="chart-card">
      <ChartToolbar mode={mode} onMode={setMode} spec={spec} handle={handle} />
      {mode === "chart" ? (
        <ChartCanvas
          spec={spec}
          theme={isDark ? "dark" : "light"}
          size={{ height: CHART_HEIGHT_PX }}
          onReady={setHandle}
        />
      ) : (
        <ChartTableView table={table} />
      )}
    </div>
  );
}

export interface ChartViewProps {
  source: string;
  rawBlock: ReactNode;
}

export default function ChartView({ source, rawBlock }: ChartViewProps) {
  const parsed = useMemo(() => parseChartSource(source), [source]);
  if (parsed.ok) return <ChartCard spec={parsed.spec} />;
  if (parsed.fallback) {
    return (
      <div className="my-3">
        <div className={TABLE_FRAME_CLASS}>
          <ChartTableView table={parsed.fallback} />
        </div>
        <ChartErrorNote code={parsed.code} />
      </div>
    );
  }
  return (
    <div className="my-3">
      {rawBlock}
      <ChartErrorNote code={parsed.code} />
    </div>
  );
}
