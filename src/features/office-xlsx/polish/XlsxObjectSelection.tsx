/**
 * 浮动对象选择框（批 1 的 renderObjectSelection 插槽，附录 A.4）：外框拖动移动，8 个手柄拖动缩放，
 * 图片的角手柄默认锁宽高比（Shift 反过来）；Delete / Backspace 删除，方向键微移，Esc 取消选择或取消拖动。
 * 组合只整组移动和缩放（定版 Q4）。拖动中只画预览框，松手才发一个 xlsx_move_object，撤销、保存都走批 2。
 * edit 为 null（只读、批 2 还没注入提交入口）时只画框；edit.axes 为 null（批 1 还没给行列布局）时
 * 不画手柄、不能拖和微移，删除照常。对齐点见 gridBridge.ts。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";

import type { XlsxSheetObject } from "../../../generated/commands";
import { isMacOS } from "../../../platform/os";
import type { XlsxGridApi, XlsxRect } from "../ui/gridTypes";
import { XLSX_OBJECT_HANDLE_PX, XLSX_PRIMARY_BUTTON } from "./constants";
import {
  anchorFor,
  dragFrame,
  locksAspect,
  nudgeRect,
  objectLogicalRect,
  pastThreshold,
  RESIZE_HANDLES,
  type XlsxObjectDragFrame,
  type XlsxObjectDragStart,
  type XlsxObjectGesture,
} from "./objectDrag";
import { deleteObjectOp, moveObjectOp, type XlsxGridAxes, type XlsxRunOps } from "./gridBridge";
import type { XlsxPxRect, XlsxResizeHandle } from "./objectAnchor";

export type XlsxObjectEditAccess = { axes: XlsxGridAxes | null; runOps: XlsxRunOps };

export type XlsxObjectSelectionProps = {
  object: XlsxSheetObject;
  /** 网格容器坐标（CSS 像素，已算缩放、冻结和滚动）。 */
  rect: XlsxRect;
  api: XlsxGridApi;
  zoom: number;
  edit: XlsxObjectEditAccess | null;
};

/** 手柄在外框上的相对位置（0 = 左 / 上，1 = 右 / 下）和光标。 */
const HANDLE_LAYOUT: Record<XlsxResizeHandle, { x: number; y: number; cursor: string }> = {
  nw: { x: 0, y: 0, cursor: "nwse-resize" },
  n: { x: 0.5, y: 0, cursor: "ns-resize" },
  ne: { x: 1, y: 0, cursor: "nesw-resize" },
  e: { x: 1, y: 0.5, cursor: "ew-resize" },
  se: { x: 1, y: 1, cursor: "nwse-resize" },
  s: { x: 0.5, y: 1, cursor: "ns-resize" },
  sw: { x: 0, y: 1, cursor: "nesw-resize" },
  w: { x: 0, y: 0.5, cursor: "ew-resize" },
};
const PERCENT = 100;
const CENTER_ON_POINT = "translate(-50%, -50%)";
const DELETE_KEYS: ReadonlySet<string> = new Set(["Delete", "Backspace"]);

type DragState = {
  start: XlsxObjectDragStart;
  x0: number;
  y0: number;
  last: XlsxObjectDragFrame | null;
};

function deselect(api: XlsxGridApi): void {
  api.dispatch({ type: "set", selection: { ...api.selection(), object: null } });
}

export function XlsxObjectSelection({ object, rect, api, zoom, edit }: XlsxObjectSelectionProps) {
  const { t } = useTranslation("editor");
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [preview, setPreview] = useState<XlsxPxRect | null>(null);
  const shown = preview ?? rect;
  const axes = edit?.axes ?? null;

  useEffect(() => {
    frameRef.current?.focus({ preventScroll: true });
  }, [object.id]);

  const commit = (logical: XlsxPxRect) => {
    if (!edit || !axes) return;
    const clear = () => setPreview(null);
    const op = moveObjectOp(api.sheetId, object, anchorFor(object, logical, axes));
    edit.runOps([op]).then(clear, clear);
  };

  const beginDrag = (gesture: XlsxObjectGesture) => (e: PointerEvent<HTMLElement>) => {
    if (!axes || e.button !== XLSX_PRIMARY_BUTTON) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      start: {
        gesture,
        screen: rect,
        logical: objectLogicalRect(object, axes),
        zoom,
        lockAspect: locksAspect(object),
      },
      x0: e.clientX,
      y0: e.clientY,
      last: null,
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    if (!drag.last && !pastThreshold(dx, dy)) return;
    drag.last = dragFrame(drag.start, dx, dy, e.shiftKey);
    setPreview(drag.last.screen);
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.last) commit(drag.last.logical);
  };

  const cancelDrag = () => {
    dragRef.current = null;
    setPreview(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (dragRef.current) cancelDrag();
      else deselect(api);
      return;
    }
    if (!edit || dragRef.current) return;
    if (DELETE_KEYS.has(e.key)) {
      e.preventDefault();
      edit.runOps([deleteObjectOp(api.sheetId, object)]).then(
        () => deselect(api),
        () => undefined,
      );
      return;
    }
    if (!axes) return;
    const next = nudgeRect(objectLogicalRect(object, axes), e.key);
    if (!next) return;
    e.preventDefault();
    commit(next);
  };

  const name = object.name || object.altText || t("office.xlsxPolish.object.unnamed");
  // Mac 键盘的「delete」键是 Backspace（DELETE_KEYS 已认），提示写 ⌫。
  const mac = isMacOS();
  return (
    <div
      ref={frameRef}
      role="group"
      tabIndex={0}
      aria-label={t(
        !edit
          ? "office.xlsxPolish.object.frameReadOnly"
          : axes
            ? mac
              ? "office.xlsxPolish.object.frameMac"
              : "office.xlsxPolish.object.frame"
            : mac
              ? "office.xlsxPolish.object.frameDeleteOnlyMac"
              : "office.xlsxPolish.object.frameDeleteOnly",
        { name },
      )}
      data-xlsx-object-selection={object.id}
      className="absolute border border-brand-500 outline-none"
      style={{
        left: shown.x,
        top: shown.y,
        width: shown.w,
        height: shown.h,
        cursor: axes ? "move" : "default",
      }}
      onPointerDown={beginDrag("move")}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={() => {
        // 正常松手时 pointerup 已清掉 dragRef；走到这里说明捕获被意外收回，按取消处理
        if (dragRef.current) cancelDrag();
      }}
      onKeyDown={onKeyDown}
    >
      {axes &&
        RESIZE_HANDLES.map((handle) => {
          const at = HANDLE_LAYOUT[handle];
          return (
            <div
              key={handle}
              aria-hidden
              data-xlsx-object-handle={handle}
              className="absolute rounded-sm border border-brand-500 bg-surface"
              style={{
                left: `${at.x * PERCENT}%`,
                top: `${at.y * PERCENT}%`,
                width: XLSX_OBJECT_HANDLE_PX,
                height: XLSX_OBJECT_HANDLE_PX,
                transform: CENTER_ON_POINT,
                cursor: at.cursor,
              }}
              onPointerDown={beginDrag(handle)}
            />
          );
        })}
    </div>
  );
}
