/**
 * 文字标注的输入中状态：点一下开一个输入框，Enter / 点别处落定，Esc 放弃。
 *
 * 当前草稿同时存在 ref 里：落定可能被「按下画布」和「输入框失焦」先后各触发一次，
 * 以 ref 为准保证只落定一次。
 */
import { useCallback, useRef, useState } from "react";
import type { TextAnnotation } from "./annotationModel";
import type { AnnotationColor } from "./constants";
import type { Point } from "./geometry";

export interface TextDraft {
  /** 输入框左上角（物理像素）。 */
  at: Point;
  value: string;
  color: AnnotationColor;
  /** 字号（物理像素）。 */
  fontPx: number;
}

export interface TextDraftApi {
  draft: TextDraft | null;
  /** 读最新草稿（不等重渲染）。 */
  current: () => TextDraft | null;
  open: (at: Point, color: AnnotationColor, fontPx: number) => void;
  change: (value: string) => void;
  recolor: (color: AnnotationColor) => void;
  /** 取走草稿并转成文字标注；没有草稿时返回 null。空文本也照样返回，由模型丢弃。 */
  take: () => TextAnnotation | null;
  discard: () => void;
}

export function toTextAnnotation(draft: TextDraft): TextAnnotation {
  return {
    kind: "text",
    at: draft.at,
    text: draft.value,
    color: draft.color,
    fontPx: draft.fontPx,
  };
}

export function useTextDraft(): TextDraftApi {
  const [draft, setDraft] = useState<TextDraft | null>(null);
  const ref = useRef<TextDraft | null>(null);

  const set = useCallback((next: TextDraft | null) => {
    ref.current = next;
    setDraft(next);
  }, []);

  const current = useCallback(() => ref.current, []);

  const open = useCallback(
    (at: Point, color: AnnotationColor, fontPx: number) => set({ at, value: "", color, fontPx }),
    [set],
  );

  const change = useCallback(
    (value: string) => {
      if (ref.current) set({ ...ref.current, value });
    },
    [set],
  );

  const recolor = useCallback(
    (color: AnnotationColor) => {
      if (ref.current) set({ ...ref.current, color });
    },
    [set],
  );

  const take = useCallback(() => {
    const taken = ref.current;
    if (!taken) return null;
    set(null);
    return toTextAnnotation(taken);
  }, [set]);

  const discard = useCallback(() => {
    if (ref.current) set(null);
  }, [set]);

  return { draft, current, open, change, recolor, take, discard };
}
