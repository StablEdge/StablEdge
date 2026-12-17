import type { ReactNode } from "react";

import type { DocxRun } from "../../../generated/commands";
import type { DocxReviewConfig } from "./review/docxReviewContext";

/**
 * 修订气泡在正文里的定位点（气泡模式）：零宽、不可编辑、没有文字。
 * 被删文字原来的位置、被删的段落标记、整行不在了时后面第一段文字的开头各放一个；
 * 页边标记层按 data-docx-balloon-anchor（气泡 id，空格分隔）量它的位置，连线从这里引到气泡。
 * changed：这一行本身有改动（所在段落还有内容留下），带 data-docx-deleted，变更竖线按它认行；
 * 整段 / 整行都不在了、只是借这里定位的不带（WPS 实测：只有气泡和连线，没有竖线）。
 */
export function balloonAnchorNode(ids: string, changed: boolean, key?: string): ReactNode {
  return (
    <span
      key={key}
      data-docx-balloon-anchor={ids}
      data-docx-deleted={changed ? "" : undefined}
      contentEditable={false}
    />
  );
}

/** 空段（没有可见文字，run 不渲染）里的定位点：段里的 run 要给气泡定位时补在占位符前面。 */
export function emptyParagraphBalloonAnchors(
  runs: readonly DocxRun[],
  review: DocxReviewConfig,
): ReactNode {
  if (!review.balloons) return null;
  const nodes: ReactNode[] = [];
  for (const run of runs) {
    const ids = review.balloonAnchorOf(run);
    if (ids) nodes.push(balloonAnchorNode(ids, true, run.id));
  }
  return nodes.length > 0 ? nodes : null;
}
