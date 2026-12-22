/**
 * Canvas 网格上的浮动对象层（附录 A.5）：图片、图表、形状 / 文本框用 DOM 叠在画布上，画不了的画占位框。
 *
 * - 经网格的 renderOverlay 挂（宿主 XlsxCanvasSheetView 合并），坐标是网格根元素内的 CSS 像素。
 * - 每帧（api.onFrame）按 api.viewport() 算摆位签名（objectLayerFrame）：挂载的对象、窗格框、zoom、选中变了
 *   才 setState 重渲染；纯滚动只把各份的 left / top 直接写到 DOM，对象内容（图表 SVG 等）不重渲染。
 *   横跨冻结线的对象分到几个窗格各画一份，每份裁到窗格里。
 * - 对象数据取会话布局 objects（布局失效、会话重开后重取）；hidden 的不画，按 z 从下到上。
 * - 点对象 → dispatch selectObject；选中的对象交给 renderObjectSelection（批 4 的 XlsxObjectSelection），
 *   没传时画一个只读细框。selectable 为 false（大表只读入口）时只显示、不接指针。
 * - 对象上的滚轮转给网格滚动（按 deltaMode 折像素；Ctrl+滚轮留给批 4 的缩放，冒泡到根元素；
 *   macOS 上 ⌘+滚轮同样是缩放，不转）。
 */
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type WheelEvent,
} from "react";
import type { XlsxSheetObject } from "../../../generated/commands";
import { isZoomWheel } from "../../../shared/localZoomInput";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import { XLSX_PRIMARY_BUTTON } from "../polish/constants";
import type { XlsxGridApi, XlsxRect } from "./gridTypes";
import {
  layerSnapshot,
  partKey,
  partOffset,
  wheelDeltaPx,
  type XlsxObjectLayerSnapshot,
} from "./objectLayerFrame";
import { XlsxObjectView } from "./XlsxObjectViews";

export { primaryPart } from "./objectLayerFrame";

export type XlsxCanvasObjectLayerProps = {
  api: XlsxGridApi;
  session: XlsxSessionHandle;
  sheetId: string;
  selectable: boolean;
  renderObjectSelection?: (obj: XlsxSheetObject, rect: XlsxRect, api: XlsxGridApi) => ReactNode;
};

const NO_OBJECTS: readonly XlsxSheetObject[] = [];

/** 当前表的对象清单：布局里的 objects，布局失效 / 会话重开时重取。 */
export function useXlsxSheetObjects(
  session: XlsxSessionHandle,
  sheetId: string,
): readonly XlsxSheetObject[] {
  const [objects, setObjects] = useState<readonly XlsxSheetObject[]>(NO_OBJECTS);
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const stopLayout = session.onLayoutInvalidate((ids) => {
      if (ids.includes(sheetId)) bump();
    });
    const stopReopen = session.onReopen(() => bump());
    return () => {
      stopLayout();
      stopReopen();
    };
  }, [session, sheetId]);
  useEffect(() => {
    let alive = true;
    session
      .layout(sheetId)
      .then((layout) => {
        if (alive) setObjects(layout.objects ?? NO_OBJECTS);
      })
      .catch(() => {
        if (alive) setObjects(NO_OBJECTS); // 布局失败由网格报错，这里只是不画对象
      });
    return () => {
      alive = false;
    };
  }, [session, sheetId, version]);
  return objects;
}

/** 旋转和翻转绕对象中心（照 Excel）；没有就不加 transform。 */
export function contentTransform(object: XlsxSheetObject): string | undefined {
  const parts: string[] = [];
  if (object.rotationDeg) parts.push(`rotate(${object.rotationDeg}deg)`);
  if (object.flipH || object.flipV) {
    parts.push(`scale(${object.flipH ? -1 : 1}, ${object.flipV ? -1 : 1})`);
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** 把快照里各份的偏移写到 DOM（滚动时每帧走这里，不经 React）。 */
function applyOffsets(snap: XlsxObjectLayerSnapshot, nodes: Map<string, HTMLDivElement>) {
  for (const { object, parts } of snap.placed) {
    for (const part of parts) {
      const node = nodes.get(partKey(object.id, part));
      if (!node) continue;
      const { left, top } = partOffset(part);
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
    }
  }
}

export function XlsxCanvasObjectLayer({
  api,
  session,
  sheetId,
  selectable,
  renderObjectSelection,
}: XlsxCanvasObjectLayerProps) {
  const objects = useXlsxSheetObjects(session, sheetId);
  const [snap, setSnap] = useState<XlsxObjectLayerSnapshot | null>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    let signature: string | null = null;
    const onFrame = () => {
      const view = api.viewport();
      const selectedId = selectable ? (api.selection().object?.objectId ?? null) : null;
      const next = view && objects.length > 0 ? layerSnapshot(view, objects, selectedId) : null;
      const nextSig = next?.signature ?? "";
      if (nextSig !== signature) {
        signature = nextSig;
        setSnap(next);
      } else if (next) {
        applyOffsets(next, nodes.current);
      }
    };
    onFrame();
    return api.onFrame(onFrame);
  }, [api, objects, selectable]);
  // 重渲染后再按同一份快照写一遍偏移：React 只比对上次的 props，挡不住两次渲染之间直接改过的 DOM
  useLayoutEffect(() => {
    if (snap) applyOffsets(snap, nodes.current);
  }, [snap]);
  if (!snap) return null;
  const { zoom, selected } = snap;

  const onWheel = (e: WheelEvent) => {
    if (isZoomWheel(e)) return;
    const z = api.viewport()?.zoom ?? zoom;
    const pos = api.scrollPosition();
    api.scrollTo(
      pos.left + wheelDeltaPx(e.deltaX, e.deltaMode) / z,
      pos.top + wheelDeltaPx(e.deltaY, e.deltaMode) / z,
    );
  };

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" data-xlsx-object-layer="">
      {snap.placed.map(({ object, parts }) =>
        parts.map((part) => {
          const key = partKey(object.id, part);
          const logicalW = part.box.w / zoom;
          const logicalH = part.box.h / zoom;
          const offset = partOffset(part);
          return (
            <div
              key={key}
              className="absolute overflow-hidden"
              style={{
                left: part.clip.x,
                top: part.clip.y,
                width: part.clip.w,
                height: part.clip.h,
              }}
            >
              <div
                ref={(node) => {
                  if (node) nodes.current.set(key, node);
                  else nodes.current.delete(key);
                }}
                data-xlsx-object-id={object.id}
                className={selectable ? "pointer-events-auto absolute cursor-default" : "absolute"}
                title={object.altText ?? undefined}
                style={{
                  left: offset.left,
                  top: offset.top,
                  width: logicalW,
                  height: logicalH,
                  transform: `scale(${zoom})`,
                  transformOrigin: "0 0",
                }}
                onPointerDown={
                  selectable
                    ? (e) => {
                        if (e.button !== XLSX_PRIMARY_BUTTON) return;
                        e.preventDefault();
                        api.dispatch({ type: "selectObject", objectId: object.id });
                        api.requestRepaint();
                      }
                    : undefined
                }
                onWheel={selectable ? onWheel : undefined}
              >
                <div className="h-full w-full" style={{ transform: contentTransform(object) }}>
                  <XlsxObjectView
                    object={object}
                    session={session}
                    width={logicalW}
                    height={logicalH}
                  />
                </div>
              </div>
            </div>
          );
        }),
      )}
      {selected ? (
        <div className="pointer-events-auto">
          {renderObjectSelection ? (
            renderObjectSelection(selected.object, selected.part.box, api)
          ) : (
            <div
              className="pointer-events-none absolute border-2 border-brand-500"
              style={{
                left: selected.part.box.x - 1,
                top: selected.part.box.y - 1,
                width: selected.part.box.w + 2,
                height: selected.part.box.h + 2,
              }}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
