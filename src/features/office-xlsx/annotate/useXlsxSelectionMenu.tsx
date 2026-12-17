/**
 * 选区工具栏的右键入口（单格也能用）：复制引用 / 引用到对话 / 标注 / 标注并引用到对话 /
 * 标注并新建对话。旧网格和 Canvas 只读视图用这里自己的菜单（外观同批 3 的 XlsxContextMenu）；
 * Canvas 编辑视图把这几项并进批 3 的菜单，点了也走这里的 run。复制引用写的内容和浮条复制、Ctrl+C
 * 一样；引用到对话经共用件的外部入口（handleRef.quote）走浮条同一条路（不建标注）；标注三项经
 * handleRef.openNote 在快照处直接打开写备注，之后攒清单、引用、新建对话的流程与浮条相同。
 */
import { useCallback, useRef, useState } from "react";
import {
  EDITOR_ANNOTATE_ACTION,
  useCanReferToChat,
  type EditorAnnotateAction,
  type EditorSelectionSnapshot,
  type EditorSelectionToolbarHandle,
} from "../../editor/selection-toolbar";
import { annotateMenuItems } from "../tools/annotateMenuModel";
import type { XlsxAnnotateCommand } from "../tools/toolTypes";
import { XlsxContextMenu } from "../tools/XlsxContextMenu";
import { copyXlsxSelection } from "./xlsxClipboardRef";

type Point = { x: number; y: number };

const ANNOTATE_ACTION_OF: Record<
  Exclude<XlsxAnnotateCommand, "copyRef" | "quote">,
  EditorAnnotateAction
> = {
  annotate: EDITOR_ANNOTATE_ACTION.ANNOTATE,
  toChat: EDITOR_ANNOTATE_ACTION.TO_CHAT,
  newChat: EDITOR_ANNOTATE_ACTION.NEW_CHAT,
};

/** A 是标注定位（XlsxAnnotationAnchor）；写成泛型，免得和两个工具栏 hook 互相 import。 */
export function useXlsxSelectionMenu<A>() {
  const canQuote = useCanReferToChat();
  const [point, setPoint] = useState<Point | null>(null);
  /** 交给 EditorSelectionToolbar 的 handleRef。 */
  const handleRef = useRef<EditorSelectionToolbarHandle<A> | null>(null);
  // 菜单项在菜单关掉后的下一个宏任务里执行（XlsxContextMenu），快照放 ref 里留到那时
  const snapshotRef = useRef<EditorSelectionSnapshot<A> | null>(null);

  const run = useCallback((command: XlsxAnnotateCommand, snapshot: EditorSelectionSnapshot<A>) => {
    if (command === "copyRef") {
      copyXlsxSelection(snapshot.text, snapshot.ref);
      return;
    }
    if (command === "quote") {
      handleRef.current?.quote(snapshot);
      return;
    }
    handleRef.current?.openNote(snapshot, ANNOTATE_ACTION_OF[command]);
  }, []);

  const open = useCallback((at: Point, snapshot: EditorSelectionSnapshot<A>) => {
    snapshotRef.current = snapshot;
    setPoint(at);
  }, []);

  const menu = (
    <XlsxContextMenu
      menu={point ? { ...point, entries: annotateMenuItems(canQuote) } : null}
      onClose={() => setPoint(null)}
      onRun={(action) => {
        const snapshot = snapshotRef.current;
        if (action.type === "annotate" && snapshot) run(action.command, snapshot);
      }}
    />
  );
  return { canQuote, open, run, handleRef, menu };
}
