/**
 * Word 编辑器的查找层：挂在编辑器根节点里、滚动区正上方的零高定位层，里面是查找条（右上角）、
 * 滚动条命中刻度和没显示出来的批注的弹出卡。全部浮在滚动区上，不挤布局。
 */
import type { RefObject } from "react";
import type { DocxComment } from "../../../generated/commands";
import type { DocxFindReplacing } from "../../office-docx/model/docxReplaceTypes";
import type { DocxSelectionController } from "../../office-docx/selection/docxSelectionTypes";
import { OfficeFindBar } from "../OfficeFindBar";
import { DocxFindCommentPopup } from "./DocxFindCommentPopup";
import { DocxFindTicks } from "./DocxFindTicks";
import { useDocxFind } from "./useDocxFind";
import "./docxFind.css";

interface DocxFindProps {
  comments: DocxComment[] | null | undefined;
  scrollRootRef: RefObject<HTMLElement | null>;
  /** 区分同时打开的多个编辑器（用文件路径）。 */
  ownerKey: string;
  /** 文档内容的版本（传 model 即可）：变了就重数。 */
  contentVersion: unknown;
  /** 跨段选区控制口：关查找条时把当前命中设成选区。 */
  selection?: DocxSelectionController | null;
  /** 替换口（编辑器的 review.replacing）。 */
  replacing?: DocxFindReplacing | null;
}

export function DocxFind({
  comments,
  scrollRootRef,
  ownerKey,
  contentVersion,
  selection,
  replacing,
}: DocxFindProps) {
  const find = useDocxFind({
    comments,
    scrollRootRef,
    ownerKey,
    contentVersion,
    selection,
    replacing,
  });
  return (
    <div data-office-find-layer="" className="relative z-30 h-0 shrink-0">
      <span ref={find.anchorRef} hidden aria-hidden="true" />
      <DocxFindTicks find={find} scrollRootRef={scrollRootRef} />
      <DocxFindCommentPopup find={find} scrollRootRef={scrollRootRef} ownerKey={ownerKey} />
      <OfficeFindBar {...find.bar} />
    </div>
  );
}
