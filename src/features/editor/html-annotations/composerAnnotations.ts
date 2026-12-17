/**
 * 目标对话输入框里实际存在的注释 chip。条数上限与截图字节额度（`shotBudget.ts`）都按它算（一条消息的真相在输入框，
 * 不在预览上的编号圆点）：发送、删除 chip、退出再进入注释模式后计数都跟着变。
 */
import { allComposerRoots, composerRootOf } from "../../chat/composerRoots";
import { htmlAnnotationsIn } from "./chatMarkers";
import type { HtmlAnnotation } from "./htmlAnnotationReference";

/** 对话输入框里的注释 chip（按出现顺序）；输入框没挂载时为空。 */
export function composerAnnotations(threadId: string): HtmlAnnotation[] {
  const root = composerRootOf(threadId);
  return root ? htmlAnnotationsIn(root) : [];
}

/** 所有已挂载输入框里的注释 chip：编号与圆点要和它们对齐（注释可能写进任一分屏）。 */
export function allComposerAnnotations(): HtmlAnnotation[] {
  return allComposerRoots().flatMap((root) => htmlAnnotationsIn(root));
}

/**
 * 下一条注释的编号：接在输入框里同一文件 chip 的最大号之后，且不小于本次会话已用到的号。
 * 重启后内存编号归零，但草稿会还原出旧 chip，只看内存就会撞号。
 */
export function nextAnnotationId(
  annotations: readonly HtmlAnnotation[],
  file: string,
  sessionNext: number,
): number {
  const used = annotations.filter((annotation) => annotation.file === file);
  return used.reduce((next, annotation) => Math.max(next, annotation.id + 1), sessionNext);
}
