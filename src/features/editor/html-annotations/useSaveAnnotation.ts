/**
 * 保存一条注释：选目标对话 → 隐藏覆盖层截图 → 组装注释 → 写进输入框 → 加编号圆点。
 */
import { useCallback, type RefObject } from "react";
import { HTML_ANNOTATION_MAX_PER_MESSAGE } from "../../../generated/htmlAnnotationProtocol";
import { insertIntoComposer } from "../../chat/composerInsert";
import { useComposerTargets, type ComposerTarget } from "../../chat/composerTargets";
import { HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES } from "../../../generated/htmlAnnotationProtocol";
import { captureAnnotationShot, type ShotRegion } from "./captureShot";
import { HTML_ANNOTATION_CAPTURE_SETTLE_FRAMES } from "./constants";
import {
  allComposerAnnotations,
  composerAnnotations,
  nextAnnotationId,
} from "./composerAnnotations";
import { ShotTooLargeError, fitsShotBudget, shotBytesOf, shotBytesUsed } from "./shotBudget";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import type { SourceContext } from "./sourceLines";
import { buildSelectionAnnotation, shotRegionOf } from "./selectionAnnotation";
import type { LayerSelection } from "./useAnnotationSelection";

/**
 * `addedShotLimit`：注释已加，但这条消息的截图字节已到上限（或加上这张就超），没附截图；
 * `addedShotTooLarge`：注释已加，但这张截图降质量后仍超单张上限，没附截图；
 * `openedNewChat`：「注释并新建对话」已新建对话并预填（新对话还没有目录放截图，不附截图）。
 */
export type SaveOutcome =
  | "added"
  | "addedNoShot"
  | "addedShotLimit"
  | "addedShotTooLarge"
  | "openedNewChat"
  | "noTarget"
  | "limitReached"
  | "failed";

/** 保存结果与写入的目标对话标题（提示里写明加到了哪个对话；拿不到为空串）。 */
export interface SaveResult {
  outcome: SaveOutcome;
  targetTitle: string;
}

export function pickComposerTarget(targets: readonly ComposerTarget[]): ComposerTarget | null {
  return targets.find((target) => target.focused) ?? targets[0] ?? null;
}

export function waitFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => {
      if (left <= 0) resolve();
      else requestAnimationFrame(() => step(left - 1));
    };
    step(count);
  });
}

type ShotIssue = "addedShotLimit" | "addedShotTooLarge" | null;

/** 截一张图并按整条消息的字节额度取舍：返回要附的路径（可能为 null）与没附的原因。 */
async function captureWithinBudget(
  threadId: string,
  region: ShotRegion,
  usedBytes: number,
): Promise<{ screenshot: string | null; issue: ShotIssue }> {
  let screenshot: string | null;
  try {
    screenshot = await captureAnnotationShot(threadId, region, usedBytes);
  } catch (err) {
    if (err instanceof ShotTooLargeError) return { screenshot: null, issue: "addedShotTooLarge" };
    throw err;
  }
  if (screenshot && !fitsShotBudget(usedBytes, await shotBytesOf(screenshot))) {
    // 已落盘的这张不引用，留在对话的 in/ 目录里，不随消息发出。
    return { screenshot: null, issue: "addedShotLimit" };
  }
  return { screenshot, issue: null };
}

export interface SaveAnnotationDeps extends SourceContext {
  file: string;
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** 截图前后切换覆盖层显隐（高亮框、评论框、圆点都不能进截图）。 */
  setHidden: (hidden: boolean) => void;
}

export function useSaveAnnotation({
  file,
  iframeRef,
  setHidden,
  getSource,
  dirty,
}: SaveAnnotationDeps) {
  const targets = useComposerTargets();

  const saveInto = useCallback(
    async (
      target: ComposerTarget,
      selection: LayerSelection,
      comment: string,
    ): Promise<SaveOutcome> => {
      const store = useHtmlAnnotationStore.getState();
      // 按目标输入框里实际的 chip 计数：一条消息的上限，与本文件的圆点无关。
      const existing = composerAnnotations(target.threadId);
      if (existing.length >= HTML_ANNOTATION_MAX_PER_MESSAGE) return "limitReached";
      // 截图额度：目标输入框里已有截图（不分文件）的实际字节之和。
      const usedBytes = await shotBytesUsed(existing);
      let issue: ShotIssue =
        usedBytes >= HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES ? "addedShotLimit" : null;
      const iframe = iframeRef.current;
      let screenshot: string | null = null;
      if (iframe && !issue) {
        setHidden(true);
        try {
          await waitFrames(HTML_ANNOTATION_CAPTURE_SETTLE_FRAMES);
          const shot = await captureWithinBudget(
            target.threadId,
            shotRegionOf(selection, iframe),
            usedBytes,
          );
          screenshot = shot.screenshot;
          issue = shot.issue;
        } finally {
          setHidden(false);
        }
      }
      const annotation = await buildSelectionAnnotation({
        id: nextAnnotationId(allComposerAnnotations(), file, store.peekNextId(file)),
        file,
        selection,
        comment,
        screenshot,
        source: { getSource, dirty },
      });
      const inserted = insertIntoComposer(target.threadId, [
        { kind: "htmlAnnotationRef", ref: annotation },
      ]);
      if (!inserted) return "failed";
      useHtmlAnnotationStore.getState().addPin(file, {
        id: annotation.id,
        threadId: target.threadId,
        selector: annotation.selector,
        comment: annotation.comment,
        hasShot: screenshot !== null,
        ...(selection.kind === "area" ? { region: selection.region } : {}),
      });
      if (screenshot) return "added";
      return issue ?? "addedNoShot";
    },
    [file, iframeRef, setHidden, getSource, dirty],
  );

  return useCallback(
    async (selection: LayerSelection, comment: string): Promise<SaveResult> => {
      const target = pickComposerTarget(targets);
      if (!target) return { outcome: "noTarget", targetTitle: "" };
      const outcome = await saveInto(target, selection, comment);
      return { outcome, targetTitle: target.title.trim() };
    },
    [targets, saveInto],
  );
}
