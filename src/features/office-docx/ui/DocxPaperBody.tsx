import { memo, useContext, useMemo } from "react";
import type { CSSProperties, RefObject } from "react";
import type { DocxBlock, DocxPage } from "../../../generated/commands";
import { useDocxWireId } from "../selection/docxSelectionContext";
import { blocksHavePageFields, resolvePageItemFields } from "./docxBodyPageFields";
import { copyAsOfficeRef } from "./docxCopyOfficeRef";
import {
  docxPageGeometry,
  headerFooterGridOf,
  lineHeightValue,
  type DocxGridSpec,
} from "./docxLayout";
import type { DocxPageItem } from "./docxPaginationUnits";
import { DocxFlow } from "./DocxFlow";
import { cssFontFamily } from "./docxFontStack";
import { DocxHeaderFooterMeasure } from "./DocxHeaderFooterMeasure";
import type { DocxPageArea, DocxSectionChrome } from "./docxHeaderFooter";
import { DocxPageNumberingContext } from "./docxHeaderFooterLayer";
import { DocxPageHeaderFooter } from "./DocxPageHeaderFooter";
import { DocxPageAnchors } from "./DocxPageAnchors";
import { PageMarginMarks } from "./DocxPageChrome";
import { colorValue, fontSizeValue } from "./docxRenderStyles";
import { DocxPageMarkup } from "./review/DocxPageMarkup";
import { chromeStyleRefIds, pageStyleRefs } from "./docxStyleRefPages";

interface DocxPaperBodyProps {
  blocks: DocxBlock[];
  /** 文档里的全部块（块序号按它算）：最终状态 / 原始状态下 blocks 会少几块；不传 = blocks。 */
  sourceBlocks?: DocxBlock[];
  page: DocxPage;
  /** 测量式分页的结果（每页的块 / 片段）。 */
  pages: DocxPageItem[][];
  /** 各页的正文区（页眉页脚挤占后）；null = 都按页边距。 */
  pageAreas?: DocxPageArea[] | null;
  /** 本节的页眉 / 页脚：排一份隐藏的测量流量高度，每页纸面上各画一份（不可编辑）。 */
  chrome?: DocxSectionChrome | null;
  headerFooterRef?: RefObject<HTMLDivElement | null>;
  /** 本节第一页的页码是否奇数（奇偶页不同时选哪一套，与分页用的同一个值）。 */
  firstPageOdd?: boolean;
  zoom: number;
  /** 批注栏宽度（px；不显示时 0）：外层占位加宽，纸面本身宽度不变。 */
  railWidth: number;
  blockOffset: number;
  path: string;
  workspaceRoot: string | null;
  editingParagraphId: string | null;
  measureRef: RefObject<HTMLDivElement | null>;
  onEditingChange: (paragraphId: string | null) => void;
  onParagraphChange: (paragraphId: string, text: string) => void;
}

function docxGridOf(page: DocxPage): DocxGridSpec {
  return {
    pitchTwips: page.docGridLinePitchTwips ?? null,
    type: page.docGridType ?? null,
    charSpace: page.docGridCharSpace ?? null,
    defaultSizeHalfPt: page.defaultSizeHalfPt ?? null,
  };
}

/**
 * 纸面：隐藏的测量流 + 各页的页面流。memo：父组件因页数回报、工具栏状态等重渲染而这些输入没变时，
 * 整棵子树跳过（大文档一次全量协调要数秒）；修订视图、排版设置、网页字体 epoch 经 context 照常生效。
 */
export const DocxPaperBody = memo(function DocxPaperBody({
  blocks,
  sourceBlocks = blocks,
  page,
  pages,
  pageAreas = null,
  chrome = null,
  headerFooterRef,
  firstPageOdd = true,
  zoom,
  railWidth,
  blockOffset,
  path,
  workspaceRoot,
  editingParagraphId,
  measureRef,
  onEditingChange,
  onParagraphChange,
}: DocxPaperBodyProps) {
  // 对象身份随 page 稳定：各页的页眉页脚层（memo）在正文重渲染时跳过。
  const geometry = useMemo(() => docxPageGeometry(page), [page]);
  const { pageWidth, pageHeight, paddingRight, paddingLeft } = geometry;
  const blockIndexById = new Map(
    sourceBlocks.map((block, index) => [block.id, blockOffset + index + 1]),
  );
  const grid = docxGridOf(page);
  const defaultFontFamily = page.defaultFontFamily ?? null;
  // 正文里的页码域按所在页重算（同页眉页脚；见 docxBodyPageFields）。
  const numbering = useContext(DocxPageNumberingContext);
  const wireIdOf = useDocxWireId();
  const hasFields = useMemo(() => blocksHavePageFields(blocks), [blocks]);
  const numbersOf = (pageIndex: number) => ({
    page: numbering.first + pageIndex,
    numPages: numbering.total || pages.length,
    sectionPages: pages.length,
    format: chrome?.pageNumberFormat ?? null,
  });
  // 页眉页脚里的 STYLEREF：按分页结果算出每页的标题文字（没有 STYLEREF 时不算）。
  const styleRefIds = useMemo(() => chromeStyleRefIds(chrome), [chrome]);
  const styleRefPages = useMemo(
    () => (styleRefIds.size > 0 ? pageStyleRefs(pages, styleRefIds) : null),
    [pages, styleRefIds],
  );
  const defaultLineHeight = (lineGrid: DocxGridSpec | null) =>
    lineHeightValue(
      page.defaultLineTwips,
      page.defaultLineRule,
      page.defaultFontFamily,
      page.defaultSizeHalfPt,
      "",
      lineGrid,
      null,
    );
  const contentFontStyle: CSSProperties = {
    color: "#000000",
    fontFamily: cssFontFamily(page.defaultFontFamily),
    fontSize: fontSizeValue(page.defaultSizeHalfPt),
    lineHeight: defaultLineHeight(grid),
  };

  // 页眉页脚不对齐行网格：默认行高按无网格算（测量流与纸面上那一层用同一个值）。
  const chromeLineHeight = defaultLineHeight(null);
  // 页眉页脚的段落：没有行网格，但字符单位缩进仍按文档默认字号（对象身份稳定，页眉页脚层 memo 照常跳过）。
  const chromeGrid = useMemo(
    () => headerFooterGridOf(page.defaultSizeHalfPt),
    [page.defaultSizeHalfPt],
  );

  return (
    <>
      {chrome && headerFooterRef && (
        <DocxHeaderFooterMeasure
          chrome={chrome}
          widthPx={geometry.contentWidth}
          fontStyle={{ ...contentFontStyle, lineHeight: chromeLineHeight }}
          defaultFontFamily={defaultFontFamily}
          grid={chromeGrid}
          measureRef={headerFooterRef}
        />
      )}
      <div
        ref={measureRef}
        aria-hidden
        style={{
          position: "absolute",
          left: -100000,
          top: 0,
          width: geometry.contentWidth,
          visibility: "hidden",
          pointerEvents: "none",
          // 块级流（保留 CSS margin 折叠）：Word/WPS 实测相邻段落间距 = max(段后, 下段段前)，
          // 与 CSS 折叠语义一致（经 WPS COM 逐段坐标验证）。测量流与页面流布局必须一致。
          display: "block",
          ...contentFontStyle,
        }}
      >
        <DocxFlow
          items={blocks.map((block) => ({ block, clip: null }))}
          blockIndexById={blockIndexById}
          editingParagraphId={null}
          defaultFontFamily={defaultFontFamily}
          grid={grid}
          containerWidthPx={geometry.contentWidth}
          onParagraphEditStart={() => {}}
          onParagraphEditEnd={() => {}}
          onParagraphChange={() => {}}
        />
      </div>

      <div
        className="flex min-w-full flex-col items-center gap-6"
        onCopy={(event) => copyAsOfficeRef(event, path, workspaceRoot, wireIdOf)}
      >
        {pages.map((pageItems, pageIndex) => {
          // 页眉 / 页脚比页边距高的页：正文区相应缩小（见 docxHeaderFooter）。
          const area = pageAreas?.[pageIndex] ?? geometry;
          const { paddingTop, paddingBottom } = area;
          return (
            <div
              key={pageIndex}
              data-docx-page=""
              data-page-size={`${page.widthTwips}x${page.heightTwips}`}
              data-page-content-h={area.contentHeight.toFixed(1)}
              style={{ width: (pageWidth + railWidth) * zoom, height: pageHeight * zoom }}
            >
              <div
                className="shadow-md"
                style={{
                  width: pageWidth,
                  minHeight: pageHeight,
                  position: "relative",
                  transform: `scale(${zoom})`,
                  transformOrigin: "top left",
                  backgroundColor: colorValue(page.backgroundColor),
                  paddingTop,
                  paddingRight,
                  paddingBottom,
                  paddingLeft,
                  ...contentFontStyle,
                }}
              >
                <PageMarginMarks
                  top={paddingTop}
                  right={paddingRight}
                  bottom={paddingBottom}
                  left={paddingLeft}
                />
                {/*
                  flow-root 建立 BFC：既阻止首块 margin 溢出页面盒，又保留块内折叠。
                  超出版心的内容照旧裁掉，但放出左右页边距里较窄的一边：段落的左右边框画在版心外面。
                */}
                <div
                  style={{
                    display: "flow-root",
                    overflow: "clip",
                    overflowClipMargin: Math.max(0, Math.min(paddingLeft, paddingRight)),
                  }}
                >
                  <DocxFlow
                    items={
                      hasFields
                        ? resolvePageItemFields(pageItems, numbersOf(pageIndex), editingParagraphId)
                        : pageItems
                    }
                    blockIndexById={blockIndexById}
                    editingParagraphId={editingParagraphId}
                    defaultFontFamily={defaultFontFamily}
                    grid={grid}
                    containerWidthPx={geometry.contentWidth}
                    isPageFlow
                    pageBox={{
                      paddingTop,
                      paddingLeft,
                      contentWidth: geometry.contentWidth,
                      pageWidth,
                    }}
                    onParagraphEditStart={onEditingChange}
                    onParagraphEditEnd={() => onEditingChange(null)}
                    onParagraphChange={onParagraphChange}
                  />
                </div>
                <DocxPageAnchors
                  items={pageItems}
                  geometry={geometry}
                  defaultFontFamily={defaultFontFamily}
                />
                {/* 放在正文流后面：页面里按文档顺序找到的第一个段落仍是正文段落。 */}
                {chrome && (
                  <DocxPageHeaderFooter
                    chrome={chrome}
                    geometry={geometry}
                    pageIndex={pageIndex}
                    pageCount={pages.length}
                    firstPageOdd={firstPageOdd}
                    lineHeight={chromeLineHeight}
                    grid={chromeGrid}
                    styleRefs={styleRefPages?.[pageIndex] ?? null}
                    defaultFontFamily={defaultFontFamily}
                  />
                )}
                <DocxPageMarkup
                  zoom={zoom}
                  pageWidth={pageWidth}
                  pageHeight={pageHeight}
                  paddingLeft={paddingLeft}
                  paddingRight={paddingRight}
                  pageIndex={pageIndex}
                  includeOrphans={blockOffset === 0 && pageIndex === 0}
                />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
});
