import { useLayoutEffect, useRef, useState } from "react";

import type { DocxBlock } from "../../../generated/commands";
import { anchorPagePosition, pageAnchorsOf, type DocxPageGeometry } from "./docxAnchorGeometry";
import { DocxAnchorArtwork } from "./DocxAnchorArt";
import { anchorHasArtwork } from "./docxAnchorArtKind";
import { DocxAnchorFrame } from "./DocxAnchors";
import type { DocxPageItem } from "./docxPaginationUnits";
import { DocxParagraphBlock } from "./DocxParagraphBlock";
import { DocxTableBlock } from "./DocxTableBlock";

const noop = () => {};

/** 文本框内容：段落与表格按文档顺序，不是分页单元、不可编辑；文本框不跟文档网格。 */
export function DocxNestedBlocks({
  blocks,
  defaultFontFamily,
}: {
  blocks: DocxBlock[];
  defaultFontFamily: string | null;
}) {
  return (
    <>
      {blocks.map((block, index) =>
        block.kind === "paragraph" ? (
          <DocxParagraphBlock
            key={block.id}
            block={block}
            blockIndex={0}
            editable={false}
            defaultFontFamily={defaultFontFamily}
            grid={null}
            atPageTop={index === 0}
            nested
            onEditStart={noop}
            onEditEnd={noop}
            onParagraphChange={noop}
          />
        ) : (
          <DocxTableBlock
            key={block.id}
            block={block}
            sourceId={block.id}
            defaultFontFamily={defaultFontFamily}
            nested
          />
        ),
      )}
    </>
  );
}

function sameTops(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((k) => Math.abs(a[k] - b[k]) < 0.5);
}

/**
 * 页面级锚定对象层：放在页面盒（position: relative）里、正文流之外，不进分页测量的行盒，
 * 也不在可编辑段落里（readEditableText 读不到）。段落相对定位用锚定段落盒在页面盒里的 offsetTop
 * （未缩放坐标，不受 transform: scale 影响）；测量前先按版心顶放。
 */
export function DocxPageAnchors({
  items,
  geometry,
  defaultFontFamily,
  oddPage = true,
}: {
  items: DocxPageItem[];
  geometry: DocxPageGeometry;
  defaultFontFamily: string | null;
  /** 本页页码是否奇数（inside / outside 对齐用）。 */
  oddPage?: boolean;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const anchors = pageAnchorsOf(items);
  const [tops, setTops] = useState<Record<string, number>>({});

  useLayoutEffect(() => {
    const pageBox = layerRef.current?.parentElement;
    if (!pageBox) return;
    const next: Record<string, number> = {};
    for (const { paragraphId } of pageAnchorsOf(items)) {
      if (paragraphId in next) continue;
      const el = Array.from(pageBox.querySelectorAll<HTMLElement>("[data-docx-block-id]")).find(
        (node) => node.dataset.docxBlockId === paragraphId && !node.closest("[data-docx-anchor]"),
      );
      if (el) next[paragraphId] = el.offsetTop;
    }
    setTops((prev) => (sameTops(prev, next) ? prev : next));
  }, [items]);

  if (anchors.length === 0) return null;
  return (
    <div ref={layerRef} data-docx-anchor-layer="" style={{ display: "contents" }}>
      {anchors.map(({ paragraphId, anchor }) => {
        const position = anchorPagePosition(
          anchor,
          geometry,
          tops[paragraphId] ?? geometry.paddingTop,
          oddPage,
        );
        return (
          <DocxAnchorFrame key={anchor.id} anchor={anchor} {...position}>
            {anchorHasArtwork(anchor) ? (
              <DocxAnchorArtwork anchor={anchor} />
            ) : (
              <DocxNestedBlocks
                blocks={anchor.blocks ?? []}
                defaultFontFamily={defaultFontFamily}
              />
            )}
          </DocxAnchorFrame>
        );
      })}
    </div>
  );
}
