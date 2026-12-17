// 仅被懒加载的 Monaco 块引用（主编辑器行号槽、并排 diff），不会把 monaco 拉进主包。
import * as monaco from "monaco-editor";
import { GIT_HUNK_CLASS } from "./constants";
import { tEditor } from "../../i18n/t";
import type { DiffHunk } from "./gitHunks";

/** 悬浮 hunk 操作回调（业务副作用由上层 `hunkActions` 落实，本层只触发）。 */
export interface HunkActionCallbacks {
  /** 保留该 hunk。 */
  onConfirmHunk: (hunk: DiffHunk) => void;
  /** 撤销该 hunk（仅还原此块为基线）。 */
  onRevertHunk: (hunk: DiffHunk) => void;
}

const HUNK_WIDGET_ID_PREFIX = "sd-git-hunk-actions-";

/**
 * 构建一个悬浮「保留 / 撤销」操作条 content widget，挂在 hunk 当前侧末行下方。
 *
 * 单栏行号槽与并排 diff 的改后侧共用这一份 DOM 与事件处理，按钮点击只回调上层。
 */
export function createHunkActionWidget(
  hunk: DiffHunk,
  callbacks: HunkActionCallbacks,
): monaco.editor.IContentWidget {
  const node = document.createElement("div");
  node.className = GIT_HUNK_CLASS.ACTIONS;
  // 阻止事件落到 Monaco 文本层，否则编辑器会在 pointer/mouse 阶段接管并吞掉 click。
  const stopEditorPointer = (e: Event) => e.stopPropagation();
  const suppressEditorMouse = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  node.addEventListener("pointerdown", stopEditorPointer);
  node.addEventListener("mousedown", suppressEditorMouse);
  node.addEventListener("click", (e) => e.stopPropagation());

  const mkBtn = (label: string, title: string, cls: string, onClick: () => void) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `${GIT_HUNK_CLASS.BTN} ${cls}`;
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener("pointerdown", stopEditorPointer);
    btn.addEventListener("mousedown", suppressEditorMouse);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  };

  node.appendChild(
    mkBtn(
      tEditor("file.hunkConfirm"),
      tEditor("file.editHunkConfirmTitle"),
      GIT_HUNK_CLASS.BTN_CONFIRM,
      () => callbacks.onConfirmHunk(hunk),
    ),
  );
  node.appendChild(
    mkBtn(
      tEditor("file.hunkCancel"),
      tEditor("file.editHunkCancelTitle"),
      GIT_HUNK_CLASS.BTN_CANCEL,
      () => callbacks.onRevertHunk(hunk),
    ),
  );

  const actionLine = Math.max(1, hunk.endLine);
  return {
    // allowEditorOverflow：渲染到编辑器 overflow widgets 层（在最上层且可点击），
    // 避免被 view-lines / 滚动条等图层遮挡导致点击落空。
    allowEditorOverflow: true,
    suppressMouseDown: true,
    getId: () => `${HUNK_WIDGET_ID_PREFIX}${hunk.id}`,
    getDomNode: () => node,
    getPosition: () => ({
      position: { lineNumber: actionLine, column: 1 },
      preference: [
        monaco.editor.ContentWidgetPositionPreference.BELOW,
        monaco.editor.ContentWidgetPositionPreference.ABOVE,
      ],
    }),
  };
}
