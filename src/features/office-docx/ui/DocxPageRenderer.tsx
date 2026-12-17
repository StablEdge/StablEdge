import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  DocxBlock,
  DocxImage,
  DocxLayoutSettings,
  DocxPage,
} from "../../../generated/commands";
import { docxPageGeometry } from "./docxLayout";
import { paginateMeasuredFlow } from "./docxPagination";
import type { DocxPageItem } from "./docxPaginationUnits";
import { DOCX_MARKUP_RAIL_WIDTH_PX } from "../constants";
import { DocxImageContext, docxImageMap } from "./docxImageContext";
import { prefetchDocxLineChars } from "../linebreak/charPrefetch";
import { useDocxFontEpoch } from "../linebreak/fontEpoch";
import {
  docxBreakKeepsSpaceBefore,
  DocxLayoutSettingsContext,
  normalizeDocxLayoutSettings,
} from "../linebreak/layoutSettings";
import { DocxPaperBody } from "./DocxPaperBody";
import {
  docxPageAreaResolver,
  measureHeaderFooterHeights,
  type DocxPageArea,
  type DocxSectionChrome,
} from "./docxHeaderFooter";
import { MarkupFirstPageOddContext, useDocxReviewConfig } from "./review/docxReviewContext";
import { blocksForView } from "./review/docxReviewVisibility";

interface DocxPageRendererProps {
  blocks: DocxBlock[];
  images: DocxImage[];
  page: DocxPage;
  zoom: number;
  onParagraphChange: (paragraphId: string, text: string) => void;
  /** 嵌入模式：不自带滚动容器/背景，由父级统一滚动（多分节并排堆叠时使用）。 */
  embedded?: boolean;
  /** 测量式分页完成后汇报本（节）的页数。 */
  onPageCountChange?: (count: number) => void;
  path: string;
  workspaceRoot: string | null;
  blockOffset: number;
  /** 本文档 settings.xml 的排版设置（inspect layoutSettings），经 context 下传给段落。 */
  layoutSettings?: DocxLayoutSettings | null;
  /** 本节的页眉 / 页脚（算各页的正文区，并画到每页纸面上；对象身份要稳定）。没有时各页都按页边距。 */
  chrome?: DocxSectionChrome | null;
  /** 本节第一页的页码是否奇数（奇偶页不同时用）。 */
  firstPageOdd?: boolean;
  /** 本节第一页的页码是否奇数（变更竖线的左右用，所有文档都算；不参与分页）。 */
  markupFirstPageOdd?: boolean;
}

export function DocxPageRenderer({
  blocks: sourceBlocks,
  images,
  page,
  zoom,
  onParagraphChange,
  embedded = false,
  onPageCountChange,
  path,
  workspaceRoot,
  blockOffset,
  layoutSettings = null,
  chrome = null,
  firstPageOdd = true,
  markupFirstPageOdd = true,
}: DocxPageRendererProps) {
  const { contentWidth, contentHeight, pageHeight, paddingTop, paddingBottom } =
    docxPageGeometry(page);
  const review = useDocxReviewConfig();
  // 最终状态 / 原始状态：该视图下不存在的段落、表格行不排，标记不存在的段落与下一段接成一段。
  // 带标记视图（行内删除线）、没有这类修订的文档拿到的就是原数组。
  // 气泡模式的带标记视图：正文按最终状态排，被删内容留零宽定位点给修订气泡。
  const blocks = useMemo(
    () => blocksForView(sourceBlocks, review.layoutView, review.balloons),
    [sourceBlocks, review.layoutView, review.balloons],
  );
  // 批注栏在页宽之外：外层占位加宽，纸面本身宽度不变。
  const railWidth = review.showRail ? DOCX_MARKUP_RAIL_WIDTH_PX : 0;
  const measureRef = useRef<HTMLDivElement>(null);
  const headerFooterRef = useRef<HTMLDivElement>(null);
  /** 各页的正文区；没有页眉页脚时 null（都按页边距）。 */
  const [pageAreas, setPageAreas] = useState<DocxPageArea[] | null>(null);
  // 图片按关系 id 取：内嵌图片在 run 里、浮动图片在段落 anchors 里（不再把全部图片堆在末页）。
  const imageMap = useMemo(() => docxImageMap(images), [images]);
  const settings = useMemo(() => normalizeDocxLayoutSettings(layoutSettings), [layoutSettings]);
  const breakKeepsBefore = docxBreakKeepsSpaceBefore(settings);
  const [pages, setPages] = useState<DocxPageItem[][]>([
    blocks.map((block) => ({ block, clip: null })),
  ]);
  const [editingParagraphId, setEditingParagraphId] = useState<string | null>(null);
  // 编辑回写回调可能每次渲染都是新的：经 ref 转成稳定回调，纸面才能在父组件重渲染时整棵跳过。
  const changeRef = useRef(onParagraphChange);
  useLayoutEffect(() => {
    changeRef.current = onParagraphChange;
  });
  const handleParagraphChange = useCallback(
    (paragraphId: string, text: string) => changeRef.current(paragraphId, text),
    [],
  );

  // 网页字体加载完成后段落按真实字宽重排，行数会变，要重新分页。
  const fontEpoch = useDocxFontEpoch();
  // 首次排版前把全篇断行要用的字一批量完（只预热量字缓存，排版结果不变）。
  prefetchDocxLineChars(blocks, {
    view: review.layoutView,
    defaultFontFamily: page.defaultFontFamily ?? null,
    defaultSizeHalfPt: page.defaultSizeHalfPt ?? null,
  });
  useLayoutEffect(() => {
    const root = measureRef.current;
    if (!root) return;
    // 页眉 / 页脚比页边距高时挤占正文区：各页按自己那套页眉页脚的高度算正文区。
    const areaOf = chrome
      ? docxPageAreaResolver(
          { pageHeight, paddingTop, paddingBottom },
          chrome,
          measureHeaderFooterHeights(headerFooterRef.current),
          firstPageOdd,
        )
      : null;
    const height = areaOf ? (index: number) => areaOf(index).contentHeight : contentHeight;
    const pageInsets = (index: number) => {
      const area = areaOf ? areaOf(index) : { paddingTop, paddingBottom };
      return { top: area.paddingTop, bottom: area.paddingBottom };
    };
    const next = paginateMeasuredFlow(blocks, root, height, { breakKeepsBefore, pageInsets });
    setPages(next);
    setPageAreas(areaOf ? next.map((_, index) => areaOf(index)) : null);
    // 视图切换会增减被删文字 / 插入文字，行数变化需要重新分页。
  }, [
    blocks,
    contentHeight,
    contentWidth,
    pageHeight,
    paddingTop,
    paddingBottom,
    review.layoutView,
    fontEpoch,
    breakKeepsBefore,
    chrome,
    firstPageOdd,
  ]);

  useEffect(() => {
    onPageCountChange?.(pages.length);
  }, [pages.length, onPageCountChange]);

  const withImages = (
    <DocxLayoutSettingsContext.Provider value={settings}>
      <DocxImageContext.Provider value={imageMap}>
        <MarkupFirstPageOddContext.Provider value={markupFirstPageOdd}>
          <DocxPaperBody
            blocks={blocks}
            sourceBlocks={sourceBlocks}
            page={page}
            pages={pages}
            pageAreas={pageAreas}
            chrome={chrome}
            headerFooterRef={headerFooterRef}
            firstPageOdd={firstPageOdd}
            zoom={zoom}
            railWidth={railWidth}
            blockOffset={blockOffset}
            path={path}
            workspaceRoot={workspaceRoot}
            editingParagraphId={editingParagraphId}
            measureRef={measureRef}
            onEditingChange={setEditingParagraphId}
            onParagraphChange={handleParagraphChange}
          />
        </MarkupFirstPageOddContext.Provider>
      </DocxImageContext.Provider>
    </DocxLayoutSettingsContext.Provider>
  );
  if (embedded) return withImages;
  return (
    <div className="h-full min-h-0 overflow-auto bg-surface-active">
      <div className="flex w-max min-w-full flex-col items-center p-6">{withImages}</div>
    </div>
  );
}
