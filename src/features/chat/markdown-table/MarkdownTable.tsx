/**
 * Markdown 表格：圆角描边卡片 + 右上角悬停浮层（复制 TSV / 下载 CSV，见 `TableToolbar`），
 * 表头可拖拽改列宽，内容超宽时横向滚动而不是把列挤成一字一行。作为 XMarkdown 的
 * table / th / td 组件注册。流式在写块里的表格还没写完，不出浮层，定稿后再出。
 */
import {
  createContext,
  useContext,
  useRef,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { LiveMarkdownBlockContext } from "../markdown-links/liveMarkdownBlock";
import { TableCellContext } from "./tableCellContext";
import { TABLE_AUTO_WIDTH } from "./constants";
import { TABLE_CARD_CLASS, TABLE_CLASS, TABLE_SCROLL_CLASS } from "./tableClasses";
import { TABLE_CARD_GROUP_CLASS, TableToolbar } from "./TableToolbar";
import { useColumnResize } from "./useColumnResize";

/** XMarkdown 给自定义组件额外塞的两个字段，不能落到 DOM 上。 */
type MarkdownElementProps<T extends "table" | "th" | "td"> = ComponentPropsWithoutRef<T> & {
  domNode?: unknown;
  streamStatus?: unknown;
  children?: ReactNode;
};

interface ResizeHandlers {
  startResize: (event: React.PointerEvent<HTMLElement>) => void;
  resetWidths: () => void;
}

const ColumnResizeContext = createContext<ResizeHandlers | null>(null);

/**
 * 单元格里的图片收成缩略图：最大 160×96（max-w-40 / max-h-24），去掉正文图片的上下外边距。
 * 任意变体选择器（类 + 标签）的特异性高于 `MarkdownImage` 自带的单类，不必 important。
 */
const CELL_IMAGE_CLASS = "[&_img]:my-0 [&_img]:max-h-24 [&_img]:max-w-40";

export function MarkdownTable({
  domNode: _domNode,
  streamStatus: _streamStatus,
  children,
  className,
  style,
  ...rest
}: MarkdownElementProps<"table">) {
  const tableRef = useRef<HTMLTableElement>(null);
  const live = useContext(LiveMarkdownBlockContext);
  const { widths, startResize, resetWidths } = useColumnResize(tableRef);
  const fixedWidth = widths ? widths.reduce((sum, width) => sum + width, 0) : null;
  return (
    <div className={`${TABLE_CARD_GROUP_CLASS} relative ${TABLE_CARD_CLASS}`}>
      {live ? null : <TableToolbar tableRef={tableRef} />}
      <div className={TABLE_SCROLL_CLASS}>
        <ColumnResizeContext.Provider value={{ startResize, resetWidths }}>
          <table
            {...rest}
            ref={tableRef}
            className={[TABLE_CLASS, className].filter(Boolean).join(" ")}
            style={
              fixedWidth === null
                ? { ...style, width: TABLE_AUTO_WIDTH }
                : { ...style, tableLayout: "fixed", width: fixedWidth }
            }
          >
            {widths ? (
              <colgroup>
                {widths.map((width, index) => (
                  <col key={index} style={{ width }} />
                ))}
              </colgroup>
            ) : null}
            {children}
          </table>
        </ColumnResizeContext.Provider>
      </div>
    </div>
  );
}

export function MarkdownTableHeaderCell({
  domNode: _domNode,
  streamStatus: _streamStatus,
  children,
  className,
  ...rest
}: MarkdownElementProps<"th">) {
  const { t } = useTranslation("chat");
  const resize = useContext(ColumnResizeContext);
  return (
    <th
      {...rest}
      className={[
        "relative whitespace-nowrap border-b border-line bg-surface-hover px-3 py-2 text-caption font-medium text-fg-muted",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
      {resize ? (
        // 列宽分隔条必须收在 th 内（right-0）：伸出单元格哪怕几像素，最后一列的分隔条
        // 就会把横向滚动容器撑出一条常驻滚动条。
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={t("markdownTable.resizeColumn")}
          title={t("markdownTable.resizeColumn")}
          onPointerDown={resize.startResize}
          onDoubleClick={resize.resetWidths}
          className="absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize select-none after:absolute after:inset-y-1.5 after:right-0 after:w-px after:bg-line hover:after:bg-fg-secondary/60"
        />
      ) : null}
    </th>
  );
}

export function MarkdownTableCell({
  domNode: _domNode,
  streamStatus: _streamStatus,
  children,
  className,
  ...rest
}: MarkdownElementProps<"td">) {
  return (
    <td
      {...rest}
      className={[
        "min-w-28 break-words border-b border-line px-3 py-2 align-top text-fg",
        CELL_IMAGE_CLASS,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <TableCellContext.Provider value>{children}</TableCellContext.Provider>
    </td>
  );
}
