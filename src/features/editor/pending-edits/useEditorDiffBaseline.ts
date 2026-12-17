import { useEffect, useRef } from "react";
import type { GitGutterUpdateOptions } from "../../../components/editor/monacoGitGutter";
import { useGitStore } from "../../../stores/gitStore";
import { loadEditorBaseline, useHasHeadChange, type EditorBaseline } from "./editorBaseline";
import { usePendingEditTarget, type PendingEditTarget } from "./usePendingEditTarget";

/** 基线来自待审改动时才铺底色、出红行块与按钮（编辑中不出）；HEAD 基线只画中性色条。 */
export function gutterUpdateOptions(actionable: boolean, dirty: boolean): GitGutterUpdateOptions {
  return {
    showHunks: actionable && !dirty,
    lineBackground: actionable,
    neutralGutter: !actionable,
  };
}

const NO_BASELINE: EditorBaseline = { baseline: null, actionable: false };

export interface EditorDiffBaseline {
  target: PendingEditTarget;
  /** 文件相对 git HEAD 有改动。 */
  headChanged: boolean;
}

/**
 * 单栏编辑器行号槽的基线编排：找改动归属（当前对话 → 本项目别的对话 → git HEAD），
 * 打开文件 / 改动变化 / git 代次变化时重新拉基线并回调 `onBaseline`。
 *
 * 跨对话查找还没回来时不先画 HEAD，免得色条从灰闪成绿。
 */
export function useEditorDiffBaseline(
  path: string,
  threadId: string | null,
  onBaseline: (next: EditorBaseline) => void,
): EditorDiffBaseline {
  const target = usePendingEditTarget(path, threadId);
  const headChanged = useHasHeadChange(path);
  const onBaselineRef = useRef(onBaseline);
  onBaselineRef.current = onBaseline;
  const change = target.change;
  const changeRef = useRef(change);
  changeRef.current = change;
  const changeKey =
    change && !change.binary
      ? `${change.path}|${change.kind}|${change.added}|${change.removed}`
      : null;
  const gitVersion = useGitStore((s) => s.snapshotForPath(path)?.version ?? s.version);
  const ownerThread = target.threadId;
  const lookupPending = target.loading;

  useEffect(() => {
    if (lookupPending) return;
    let cancelled = false;
    loadEditorBaseline(path, changeKey ? ownerThread : null, changeRef.current)
      .catch(() => NO_BASELINE) // best-effort：取基线失败则不画行号槽。
      .then((next) => {
        if (!cancelled) onBaselineRef.current(next);
      });
    return () => {
      cancelled = true;
    };
  }, [path, gitVersion, ownerThread, changeKey, lookupPending]);

  return { target, headChanged };
}
