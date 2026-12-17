import type { CSSProperties, RefObject } from "react";
import { DocxFlow } from "./DocxFlow";
import {
  headerFooterEntries,
  headerFooterHeightProps,
  type DocxSectionChrome,
} from "./docxHeaderFooter";
import { HEADER_FOOTER_REVIEW_CONFIG } from "./docxHeaderFooterLayer";
import { DocxImageContext } from "./docxImageContext";
import type { DocxGridSpec } from "./docxLayout";
import { ReviewConfigContext } from "./review/docxReviewContext";

const NO_BLOCK_INDEX = new Map<string, number>();
const noop = () => {};

/**
 * 隐藏的页眉 / 页脚测量流：每套页眉、页脚各排一份，只用来量高度（分页时算各页的正文区，见 docxHeaderFooter）。
 * 与正文同一套段落 / 表格排版，但不对齐行网格（WPS 实测 y47_hf_grid）；宽度 = 版心宽。
 * 修订视图、图片都与画到纸面上的那一层（DocxPageHeaderFooter）同一口径；页码域用文件里存的旧值（不影响高度）。
 * 放在各页（data-docx-page）之外：对照台、批注定位、复制引用都只看页面里的块。
 */
export function DocxHeaderFooterMeasure({
  chrome,
  widthPx,
  fontStyle,
  defaultFontFamily,
  grid,
  measureRef,
}: {
  chrome: DocxSectionChrome;
  widthPx: number;
  /** 页面默认字体 / 字号 / 行高（行高按无网格算）。 */
  fontStyle: CSSProperties;
  defaultFontFamily: string | null;
  /** 不带行网格的网格（headerFooterGridOf）：字符单位缩进的默认字号。 */
  grid: DocxGridSpec;
  measureRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={measureRef}
      aria-hidden
      style={{
        position: "absolute",
        left: -100000,
        top: 0,
        width: widthPx,
        visibility: "hidden",
        pointerEvents: "none",
      }}
    >
      <ReviewConfigContext.Provider value={HEADER_FOOTER_REVIEW_CONFIG}>
        {headerFooterEntries(chrome).map(([key, blocks, images]) => (
          <DocxImageContext.Provider key={key} value={images}>
            {/* flow-root：首段段前、末段段后都算在高度里（y47_hf_space）。 */}
            <div {...headerFooterHeightProps(key)} style={{ display: "flow-root", ...fontStyle }}>
              <DocxFlow
                items={blocks.map((block) => ({ block, clip: null }))}
                blockIndexById={NO_BLOCK_INDEX}
                editingParagraphId={null}
                defaultFontFamily={defaultFontFamily}
                grid={grid}
                containerWidthPx={widthPx}
                onParagraphEditStart={noop}
                onParagraphEditEnd={noop}
                onParagraphChange={noop}
              />
            </div>
          </DocxImageContext.Provider>
        ))}
      </ReviewConfigContext.Provider>
    </div>
  );
}
