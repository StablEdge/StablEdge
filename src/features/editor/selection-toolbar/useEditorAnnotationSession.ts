import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createAnnotationId } from "../markdown-annotations/annotationFormat";
import type { EditorAnnotation, EditorAnnotationSession } from "./selectionToolbarTypes";

/**
 * 本文件的待提交标注清单：只在内存里，组件卸载或 docKey（文件路径）变了就清空，不写进文件。
 */
export function useEditorAnnotationSession<A = unknown>(
  docKey: string,
): EditorAnnotationSession<A> {
  const [annotations, setAnnotations] = useState<readonly EditorAnnotation<A>[]>([]);
  const keyRef = useRef(docKey);
  useEffect(() => {
    if (keyRef.current === docKey) return;
    keyRef.current = docKey;
    setAnnotations([]);
  }, [docKey]);
  const add = useCallback((entry: Omit<EditorAnnotation<A>, "id">) => {
    const next: EditorAnnotation<A> = { ...entry, id: createAnnotationId() };
    setAnnotations((list) => [...list, next]);
    return next;
  }, []);
  const remove = useCallback((id: string) => {
    setAnnotations((list) => list.filter((item) => item.id !== id));
  }, []);
  const clear = useCallback(() => setAnnotations([]), []);
  return useMemo(() => ({ annotations, add, remove, clear }), [add, annotations, clear, remove]);
}
