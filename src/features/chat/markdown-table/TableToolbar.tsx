/**
 * 表格右上角的悬停浮层：复制 TSV / 下载 CSV 两个图标按钮。
 *
 * 浮层脱离文档流（absolute），显隐只改透明度，不会让表格上下跳动。鼠标移入表格卡片或键盘
 * 焦点进入时显示；没有悬停能力的设备（触屏）常显；复制成功后的「已复制」反馈期间也保持显示，
 * 免得鼠标移开就看不到结果。隐藏时同时关掉 pointer-events，透明按钮不会被误点。
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { Check, Copy, Download } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CMD } from "../../../platform/commands";
import { pickSaveFilePath } from "../../../platform/dialog";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { copyText } from "../../../components/Chat/messageText";
import {
  TABLE_COPIED_FEEDBACK_MS,
  TABLE_CSV_BOM,
  TABLE_CSV_EXTENSION,
  TABLE_CSV_FILE_PREFIX,
  TABLE_TOOLBAR_ICON_SIZE,
} from "./constants";
import { csvFileName, readTableMatrix, toCsv, toTsv } from "./tableExport";

/** 卡片上的 Tailwind 命名分组，浮层按它的 hover / focus-within 显隐。 */
export const TABLE_CARD_GROUP_CLASS = "group/table";

const BAR_BASE_CLASS =
  "absolute right-1.5 top-1.5 z-20 flex items-center gap-0.5 rounded-md bg-surface p-0.5 shadow-md ring-1 ring-line transition-opacity duration-150";
/** 移出后稍等再收起，鼠标掠过表格边缘时不闪；移入立即显示。 */
const BAR_REVEAL_CLASS =
  "pointer-events-none opacity-0 delay-100 group-hover/table:pointer-events-auto group-hover/table:opacity-100 group-hover/table:delay-0 group-focus-within/table:pointer-events-auto group-focus-within/table:opacity-100 group-focus-within/table:delay-0 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";
/** 「已复制」反馈期间常显；显示时必须同时能点，否则鼠标移开再回来时整组按钮是透明挡板。 */
const BAR_PINNED_CLASS = "pointer-events-auto opacity-100";
/**
 * 按钮是固定的正方形（主题 spacing 的 size-6），图标用 grid 居中：两个按钮一样大、图标落在
 * 正中，悬停底色的范围就是按钮本身。不靠 padding 撑尺寸，主题图标换成 span / img 也不会撑歪。
 */
const TOOL_BUTTON_CLASS =
  "grid size-6 shrink-0 place-items-center rounded p-0 leading-none text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";
/** 图标不接收指针：按下落在图标上还是按钮空白处，命中的都是按钮本身。 */
const TOOL_ICON_CLASS = "pointer-events-none block";

export function TableToolbar({ tableRef }: { tableRef: RefObject<HTMLTableElement | null> }) {
  const { t } = useTranslation("chat");
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(timerRef.current ?? undefined), []);

  const handleCopy = async () => {
    const table = tableRef.current;
    if (!table || !(await copyText(toTsv(readTableMatrix(table))))) return;
    setCopied(true);
    clearTimeout(timerRef.current ?? undefined);
    timerRef.current = setTimeout(() => setCopied(false), TABLE_COPIED_FEEDBACK_MS);
  };

  const handleDownload = async () => {
    const table = tableRef.current;
    if (!table) return;
    try {
      const path = await pickSaveFilePath({
        defaultPath: csvFileName(TABLE_CSV_FILE_PREFIX, TABLE_CSV_EXTENSION),
        filters: [{ name: "CSV", extensions: [TABLE_CSV_EXTENSION] }],
      });
      if (!path) return;
      const content = TABLE_CSV_BOM + toCsv(readTableMatrix(table));
      await invokeCmd(CMD.FS_WRITE_TEXT, { path, content });
    } catch (error) {
      logger.warn("[markdown-table] 下载表格失败", error);
    }
  };

  const copyLabel = copied ? t("markdownTable.copied") : t("markdownTable.copy");
  const downloadLabel = t("markdownTable.download");
  return (
    <div
      role="toolbar"
      data-testid="markdown-table-toolbar"
      data-pinned={copied ? "true" : undefined}
      className={`${BAR_BASE_CLASS} ${copied ? BAR_PINNED_CLASS : BAR_REVEAL_CLASS}`}
    >
      <button
        type="button"
        className={TOOL_BUTTON_CLASS}
        aria-label={copyLabel}
        title={copyLabel}
        onClick={() => void handleCopy()}
      >
        {copied ? (
          <Check size={TABLE_TOOLBAR_ICON_SIZE} className={`${TOOL_ICON_CLASS} text-success`} />
        ) : (
          <Copy size={TABLE_TOOLBAR_ICON_SIZE} className={TOOL_ICON_CLASS} />
        )}
      </button>
      <button
        type="button"
        className={TOOL_BUTTON_CLASS}
        aria-label={downloadLabel}
        title={downloadLabel}
        onClick={() => void handleDownload()}
      >
        <Download size={TABLE_TOOLBAR_ICON_SIZE} className={TOOL_ICON_CLASS} />
      </button>
    </div>
  );
}
