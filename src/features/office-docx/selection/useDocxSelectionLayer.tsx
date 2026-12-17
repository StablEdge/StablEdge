/**
 * 跨段选区在编辑器里的总装：选区本体、拦截提示、范围编辑、接收框输入、右键菜单。
 * DocxEditorBody 只接四样东西：键盘 / 鼠标入口、浮层（接收框 + 菜单）、工具条提示、context 包装。
 */
import { useCallback, useMemo, type ReactNode } from "react";

import { OfficeReferenceNotice } from "../../office-editor/shared/chat-reference/OfficeReferenceNotice";
import { useOfficeReferenceNotice } from "../../office-editor/shared/chat-reference/officeChatReference";
import { useDocxSelectionBlocked } from "./docxSelectionBlocked";
import { DocxSelectionContext, DocxWireIdContext } from "./docxSelectionContext";
import type { DocxSelectionEditing } from "./docxSelectionEditTypes";
import { DocxSelectionMenu } from "./DocxSelectionMenu";
import { DocxSelectionNotice } from "./DocxSelectionNotice";
import { DocxSelectionSink } from "./DocxSelectionSink";
import { useDocxCrossSelection, type DocxCrossSelectionOptions } from "./useDocxCrossSelection";
import { useDocxSelectionEdit } from "./useDocxSelectionEdit";
import { useDocxSelectionSinkInput } from "./useDocxSelectionSinkInput";
import { useDocxSelectionToolbar } from "./useDocxSelectionToolbar";

export interface DocxSelectionLayerOptions extends DocxCrossSelectionOptions {
  /** 写回的范围编辑口（接口.md §3.0）；没有时编辑一律给「暂时不能这样修改」。 */
  editing: DocxSelectionEditing | null;
  /** 右键菜单里有没有「新建批注」（和工具条一致：原始状态视图下没有）。 */
  showNewComment: boolean;
}

export function useDocxSelectionLayer(options: DocxSelectionLayerOptions) {
  const { path, workspaceRoot, model, scrollRootRef, editing, showNewComment } = options;
  const selection = useDocxCrossSelection(options);
  const { controller, wireIdOf } = selection;
  const blocked = useDocxSelectionBlocked(controller, path);
  const referenced = useOfficeReferenceNotice(path);
  const edit = useDocxSelectionEdit({
    controller,
    editing,
    onBlocked: blocked.block,
    model,
    scrollRootRef,
  });
  const clipboard = useMemo(
    () => ({ path, workspaceRoot, wireIdOf }),
    [path, workspaceRoot, wireIdOf],
  );
  const input = useDocxSelectionSinkInput({ controller, edit, model, clipboard, scrollRootRef });
  const toolbar = useDocxSelectionToolbar({ path, model, controller, clipboard, scrollRootRef });

  const overlay = (
    <>
      <DocxSelectionSink sink={selection.sink} input={input} />
      <DocxSelectionMenu
        controller={controller}
        scrollRootRef={scrollRootRef}
        model={model}
        clipboard={clipboard}
        edit={edit}
        showNewComment={showNewComment}
        onReferenceResult={referenced.show}
      />
      {toolbar.toolbar}
    </>
  );
  // 拦截提示优先；「引用到对话」的结果提示只在没有拦截时短暂显示。
  const notice = blocked.blocked ? (
    <DocxSelectionNotice blocked={blocked.blocked} onDismiss={blocked.dismiss} />
  ) : referenced.result ? (
    <OfficeReferenceNotice result={referenced.result} />
  ) : null;
  const provide = useCallback(
    (children: ReactNode) => (
      <DocxSelectionContext.Provider value={controller}>
        <DocxWireIdContext.Provider value={wireIdOf}>{children}</DocxWireIdContext.Provider>
      </DocxSelectionContext.Provider>
    ),
    [controller, wireIdOf],
  );

  return {
    controller,
    onKeyDown: selection.onKeyDown,
    onMouseDown: selection.onMouseDown,
    overlay,
    /** 待提交标注底栏：absolute，挂在编辑区 relative 容器里。 */
    batchBar: toolbar.batchBar,
    notice,
    provide,
  };
}
