import type { DocxBlock } from "../../../generated/commands";
import { anchorFloatBox, anchorFlowOf, anchorSpaceHeightPx } from "./docxAnchorGeometry";
import { DocxPicture } from "./DocxPicture";

type DocxParagraphModel = Extract<DocxBlock, { kind: "paragraph" }>;

/**
 * 锚定对象在正文流里的部分（放在段首，测量流与页面流一致）：
 * - 上下型：块级占位，高度到对象底边 + 下方环绕距离，文字从对象下方开始（对象本身画在页面层）；
 * - 四周型图片：CSS float 近似，图片画在这里，文字绕到另一侧。
 * 都不含文字（readEditableText 读不到），float 的盒会被分页测量当作行盒（不在图片中间拆页）。
 */
export function DocxFlowAnchors({ block }: { block: DocxParagraphModel }) {
  const anchors = block.anchors ?? [];
  if (anchors.length === 0) return null;
  return (
    <>
      {anchors.map((anchor) => {
        const flow = anchorFlowOf(anchor);
        if (flow === "space") {
          return (
            <span
              key={anchor.id}
              data-docx-anchor-space={anchor.id}
              contentEditable={false}
              style={{ display: "block", height: anchorSpaceHeightPx(anchor) }}
            />
          );
        }
        if (flow !== "float" || !anchor.relationshipId) return null;
        const box = anchorFloatBox(anchor);
        return (
          <span
            key={anchor.id}
            data-docx-anchor={anchor.id}
            data-docx-anchor-kind={anchor.kind}
            contentEditable={false}
            style={{ ...box, display: "block", lineHeight: 0, textIndent: 0 }}
          >
            <DocxPicture
              relationshipId={anchor.relationshipId}
              width={box.width}
              height={box.height}
              style={{ display: "block" }}
            />
          </span>
        );
      })}
    </>
  );
}
