import type { DocxRevision } from "../../../../generated/commands";

const PAGE_SCOPE = "[data-docx-page] ";

function attrSelector(name: string, value: string): string {
  return `[${name}="${value.replace(/["\\]/g, "\\$&")}"]`;
}

/**
 * 修订在页面上的位置（只找分页后的页面，不找隐藏的测量层）：优先修订元素本身，
 * 没有（段落标记、格式、表格修订）时退到所在段落。
 */
export function revisionElement(root: ParentNode | null, revision: DocxRevision): Element | null {
  if (!root) return null;
  const byId = root.querySelector(PAGE_SCOPE + attrSelector("data-docx-revision-id", revision.id));
  if (byId) return byId;
  const paragraphId = revision.paragraphId ?? revision.blockId;
  if (!paragraphId) return null;
  return root.querySelector(
    [
      PAGE_SCOPE + attrSelector("data-docx-para-id", paragraphId),
      PAGE_SCOPE + attrSelector("data-docx-block-id", paragraphId),
    ].join(", "),
  );
}
