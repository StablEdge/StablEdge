import { memo, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { useDocxFontEpoch } from "../linebreak/fontEpoch";
import type { DocxPageGeometry } from "./docxAnchorGeometry";
import { DocxFlow } from "./DocxFlow";
import {
  headerFooterVariant,
  type DocxHeaderFooterKind,
  type DocxSectionChrome,
} from "./docxHeaderFooter";
import { headerFooterFrameBox } from "./docxHeaderFooterFrames";
import {
  DocxPageNumberingContext,
  HEADER_FOOTER_LAYER_ATTR,
  HEADER_FOOTER_REVIEW_CONFIG,
} from "./docxHeaderFooterLayer";
import {
  resolvePageFields,
  type DocxHeaderFooterPartView,
  type DocxPlacedFrame,
} from "./docxHeaderFooterParts";
import { DocxImageContext } from "./docxImageContext";
import type { DocxGridSpec } from "./docxLayout";
import { DocxPageAnchors } from "./DocxPageAnchors";
import { ReviewConfigContext } from "./review/docxReviewContext";
import type { DocxPageStyleRefs } from "./docxStyleRefPages";

const NO_BLOCK_INDEX = new Map<string, number>();
const SLOT_ATTR = "data-docx-hf-slot";
const noop = () => {};

function sameTops(a: Record<number, number>, b: Record<number, number>): boolean {
  const keys = Object.keys(b);
  return (
    keys.length === Object.keys(a).length &&
    keys.every((key) => Math.abs((a[Number(key)] ?? Infinity) - b[Number(key)]!) < 0.5)
  );
}

interface PartProps {
  kind: DocxHeaderFooterKind;
  part: DocxHeaderFooterPartView;
  /** 页眉顶到纸张上沿 / 页脚底到纸张下沿的距离（px）。 */
  edgePx: number;
  geometry: DocxPageGeometry;
  page: number;
  numPages: number;
  sectionPages: number;
  format: string | null;
  styleRefs: DocxPageStyleRefs | null;
  defaultFontFamily: string | null;
  grid: DocxGridSpec;
}

function FrameBox({
  placed,
  geometry,
  oddPage,
  flowTop,
  defaultFontFamily,
  grid,
}: {
  placed: DocxPlacedFrame;
  geometry: DocxPageGeometry;
  oddPage: boolean;
  flowTop: number | null;
  defaultFontFamily: string | null;
  grid: DocxGridSpec;
}) {
  const box = headerFooterFrameBox(placed, geometry, oddPage, flowTop);
  if (!box) return null;
  return (
    <div
      data-docx-hf-frame=""
      style={{
        position: "absolute",
        display: "flow-root",
        left: box.left,
        top: box.top,
        transform: `translate(${-box.shiftX * 100}%, ${-box.shiftY * 100}%)`,
        width: box.width ?? "max-content",
        height: box.height ?? undefined,
        minHeight: box.minHeight ?? undefined,
      }}
    >
      <DocxFlow
        items={placed.frame.blocks.map((block) => ({ block, clip: null }))}
        blockIndexById={NO_BLOCK_INDEX}
        editingParagraphId={null}
        defaultFontFamily={defaultFontFamily}
        grid={grid}
        containerWidthPx={box.lineWidth}
        onParagraphEditStart={noop}
        onParagraphEditEnd={noop}
        onParagraphChange={noop}
      />
    </div>
  );
}

/** 一页上的页眉或页脚：流里的块照测量流那样排（不对齐行网格），图文框、文本框、浮动图片另画在页面坐标上。 */
const HeaderFooterPart = memo(function HeaderFooterPart({
  kind,
  part,
  edgePx,
  geometry,
  page,
  numPages,
  sectionPages,
  format,
  styleRefs,
  defaultFontFamily,
  grid,
}: PartProps) {
  const flowRef = useRef<HTMLDivElement>(null);
  const contentWidth = geometry.pageWidth - geometry.paddingLeft - geometry.paddingRight;
  const { items, frames } = useMemo(() => {
    const numbers = { page, numPages, sectionPages, format, styleRefs };
    return {
      items: resolvePageFields(part.blocks, numbers).map((block) => ({ block, clip: null })),
      frames: part.frames.map((placed) => {
        const blocks = resolvePageFields(placed.frame.blocks, numbers);
        return blocks === placed.frame.blocks
          ? placed
          : { ...placed, frame: { ...placed.frame, blocks } };
      }),
    };
  }, [part, page, numPages, sectionPages, format, styleRefs]);

  // 纵向相对文字的图文框：量它后面那一块的顶（页面盒坐标）；网页字体到了行高会变，跟着重量。
  const slots = new Set(frames.filter((f) => f.frame.vAnchor === "text").map((f) => f.before));
  const [tops, setTops] = useState<Record<number, number>>({});
  const fontEpoch = useDocxFontEpoch();
  useLayoutEffect(() => {
    const next: Record<number, number> = {};
    flowRef.current?.querySelectorAll<HTMLElement>(`:scope > [${SLOT_ATTR}]`).forEach((el) => {
      next[Number(el.getAttribute(SLOT_ATTR))] = el.offsetTop;
    });
    setTops((prev) => (sameTops(prev, next) ? prev : next));
  }, [items, frames, geometry, edgePx, fontEpoch]);

  const flowOf = (item: (typeof items)[number]) => (
    <DocxFlow
      key={item.block.id}
      items={[item]}
      blockIndexById={NO_BLOCK_INDEX}
      editingParagraphId={null}
      defaultFontFamily={defaultFontFamily}
      grid={grid}
      containerWidthPx={contentWidth}
      onParagraphEditStart={noop}
      onParagraphEditEnd={noop}
      onParagraphChange={noop}
    />
  );
  const edge =
    kind === "header" ? { marginTop: edgePx } : { marginTop: "auto", marginBottom: edgePx };
  return (
    <DocxImageContext.Provider value={part.images}>
      {/* 不设定位：里面段落的 offsetTop 相对页眉页脚层（= 页面盒坐标）。flow-root 同测量流。 */}
      <div
        ref={flowRef}
        data-docx-hf-part={kind}
        style={{
          display: "flow-root",
          flex: "none",
          width: contentWidth,
          marginLeft: geometry.paddingLeft,
          ...edge,
        }}
      >
        {items.map((item, index) =>
          // 包一层不带边框和内边距的块：外边距照常穿过去，它的顶就是里面那一块的顶。
          slots.has(index) ? (
            <div key={item.block.id} {...{ [SLOT_ATTR]: index }}>
              {flowOf(item)}
            </div>
          ) : (
            flowOf(item)
          ),
        )}
        {slots.has(items.length) && <div {...{ [SLOT_ATTR]: items.length }} />}
        <DocxPageAnchors
          items={items}
          geometry={geometry}
          defaultFontFamily={defaultFontFamily}
          oddPage={Math.abs(page) % 2 === 1}
        />
      </div>
      {frames.map((placed, index) => (
        <FrameBox
          key={index}
          placed={placed}
          geometry={geometry}
          oddPage={Math.abs(page) % 2 === 1}
          flowTop={tops[placed.before] ?? null}
          defaultFontFamily={defaultFontFamily}
          grid={grid}
        />
      ))}
    </DocxImageContext.Provider>
  );
});

/**
 * 一页的页眉 / 页脚层：铺满页面盒的绝对定位层，页眉从「页眉距边界」往下排，页脚的底落在「页脚距边界」上。
 * 用哪一套（首页 / 偶数页 / 默认）与分页时算正文区用的是同一个规则；页码域按本页重算。
 * 不可选中、不可点：不进复制引用、批注选区和修订点击。
 */
export function DocxPageHeaderFooter({
  chrome,
  geometry,
  pageIndex,
  pageCount,
  firstPageOdd,
  lineHeight,
  styleRefs = null,
  defaultFontFamily,
  grid,
}: {
  chrome: DocxSectionChrome;
  geometry: DocxPageGeometry;
  /** 本节第几页（从 0 起）和本节的页数。 */
  pageIndex: number;
  pageCount: number;
  firstPageOdd: boolean;
  /** 页面默认行高（不对齐行网格）。 */
  lineHeight: CSSProperties["lineHeight"];
  /** 本页的 STYLEREF 文字（页眉页脚里没有 STYLEREF 时不传）。 */
  styleRefs?: DocxPageStyleRefs | null;
  defaultFontFamily: string | null;
  /** 不带行网格的网格（headerFooterGridOf）：字符单位缩进的默认字号。 */
  grid: DocxGridSpec;
}) {
  const numbering = useContext(DocxPageNumberingContext);
  const variant = headerFooterVariant(chrome, pageIndex, firstPageOdd);
  const header = chrome.draw?.header[variant];
  const footer = chrome.draw?.footer[variant];
  if (!header && !footer) return null;
  const partOf = (kind: DocxHeaderFooterKind, part: DocxHeaderFooterPartView) => (
    <HeaderFooterPart
      kind={kind}
      part={part}
      edgePx={kind === "header" ? chrome.headerPx : chrome.footerPx}
      geometry={geometry}
      page={numbering.first + pageIndex}
      // 没有上层给全文页数时（单独渲染一节）：按本节页数。
      numPages={part.uses.numPages ? numbering.total || pageCount : 0}
      sectionPages={part.uses.sectionPages ? pageCount : 0}
      format={chrome.pageNumberFormat ?? null}
      styleRefs={styleRefs}
      defaultFontFamily={defaultFontFamily}
      grid={grid}
    />
  );
  return (
    <ReviewConfigContext.Provider value={HEADER_FOOTER_REVIEW_CONFIG}>
      <div
        {...{ [HEADER_FOOTER_LAYER_ATTR]: "" }}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: geometry.pageWidth,
          height: geometry.pageHeight,
          display: "flex",
          flexDirection: "column",
          overflow: "clip",
          pointerEvents: "none",
          userSelect: "none",
          lineHeight,
        }}
      >
        {header && partOf("header", header)}
        {footer && partOf("footer", footer)}
      </div>
    </ReviewConfigContext.Provider>
  );
}
