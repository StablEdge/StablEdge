import type { DocxGridSpec } from "./docxLayout";
import { floatBox, type DocxPageBox } from "./docxPaginationFloat";
import type { DocxPageItem } from "./docxPaginationUnits";
import { DocxParagraphBlock } from "./DocxParagraphBlock";
import { DocxTableBlock } from "./DocxTableBlock";

interface DocxFlowProps {
  items: DocxPageItem[];
  blockIndexById: Map<string, number>;
  editingParagraphId: string | null;
  defaultFontFamily: string | null;
  grid: DocxGridSpec | null;
  /** 内容区宽度（px，未缩放）：自算断行的行宽来源。测量流与页面流必须传同一个值。 */
  containerWidthPx?: number | null;
  /** 真实页面流（非测量流）：首个块在页顶，不加段前；分页标了 keepBefore 的除外（见 paginateMeasuredFlow）。 */
  isPageFlow?: boolean;
  /** 真实页面流里正文区在纸面上的位置：绕排的浮动表格按它绝对定位（页面盒是定位元素）。 */
  pageBox?: DocxPageBox | null;
  onParagraphEditStart: (paragraphId: string) => void;
  onParagraphEditEnd: () => void;
  onParagraphChange: (paragraphId: string, text: string) => void;
}

/**
 * 页面流里的表格片段。行内跨页的片段放在裁剪窗口里：offsetPx = 顶部裁掉的高度（续片），
 * heightPx = 露出的高度（last = 露到片段底）。跨页重复的标题行不是分页单元，对照台不量（data-docx-repeat）。
 */
function TableItem({
  item,
  defaultFontFamily,
  grid,
  pageBox,
}: {
  item: DocxPageItem;
  defaultFontFamily: string | null;
  grid: DocxGridSpec | null;
  pageBox: DocxPageBox | null;
}) {
  if (item.block.kind !== "table") return null;
  const float =
    item.float && item.block.floating && pageBox
      ? floatBox(item.block.floating, item.float.topPx, pageBox)
      : null;
  const block = float ? { ...item.block, align: float.align } : item.block;
  const table = (
    <DocxTableBlock
      block={block}
      sourceId={item.block.id.replace(/-page\d+(-header)?$/, "")}
      defaultFontFamily={defaultFontFamily}
      grid={grid}
      nested={item.repeat === true}
      cellLayout
    />
  );
  if (item.repeat) return <div data-docx-repeat="">{table}</div>;
  if (float) {
    // 不占正文流：包含块是页面盒（正文流容器不是定位元素，也就不被它的 overflow 裁掉）。
    const { top, left, width } = float;
    return (
      <div data-docx-float="" style={{ position: "absolute", top, left, width }}>
        {table}
      </div>
    );
  }
  const clip = item.clip;
  const shift = item.shiftPx ? { position: "relative" as const, top: item.shiftPx } : null;
  if (!clip) return shift ? <div style={shift}>{table}</div> : table;
  return (
    <div
      data-docx-clip=""
      style={{ overflow: "hidden", height: clip.last ? undefined : clip.heightPx, ...shift }}
    >
      <div style={{ marginTop: -clip.offsetPx }}>{table}</div>
    </div>
  );
}

export function DocxFlow({
  items,
  blockIndexById,
  editingParagraphId,
  defaultFontFamily,
  grid,
  containerWidthPx = null,
  isPageFlow = false,
  pageBox = null,
  onParagraphEditStart,
  onParagraphEditEnd,
  onParagraphChange,
}: DocxFlowProps) {
  // 页首 = 第一个占正文流的块（绕排的浮动表格不占流）。
  const lead = Math.max(
    0,
    items.findIndex((item) => !item.float),
  );
  const render = (item: DocxPageItem, index: number) =>
    item.block.kind === "paragraph" ? (
      <DocxParagraphBlock
        // 文字变了就整段重挂：编辑时浏览器直接改过 DOM，修订式编辑又会改变 run 结构，原地协调会错位。
        key={`${item.block.id}-${index}-${item.block.text}`}
        block={item.block}
        blockIndex={blockIndexById.get(item.block.id) ?? 1}
        editable={editingParagraphId === item.block.id}
        defaultFontFamily={defaultFontFamily}
        grid={grid}
        containerWidthPx={containerWidthPx}
        clip={item.clip}
        atPageTop={isPageFlow && index === lead && item.keepBefore !== true}
        pageTop={isPageFlow && index === lead}
        onEditStart={onParagraphEditStart}
        onEditEnd={onParagraphEditEnd}
        onParagraphChange={onParagraphChange}
      />
    ) : (
      <TableItem
        key={`${item.block.id}-${index}`}
        item={item}
        defaultFontFamily={defaultFontFamily}
        grid={grid}
        pageBox={pageBox}
      />
    );
  // 绕排：表上那块放进定高的容器，表下那块就从 regionTopPx 处接着排（见 paginateMeasuredFlow）。
  const split = items.findIndex((item) => item.regionTopPx != null);
  if (split < 0) return <>{items.map(render)}</>;
  return (
    <>
      <div
        data-docx-float-above=""
        style={{ display: "flow-root", height: items[split]!.regionTopPx! }}
      >
        {items.slice(0, split).map(render)}
      </div>
      {items.slice(split).map((item, offset) => render(item, split + offset))}
    </>
  );
}
