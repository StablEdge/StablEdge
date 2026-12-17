/**
 * 读屏播报区（批 4，0.4.5.x）：视觉上隐藏的 role="status" live region，可编辑和只读两个入口都挂（宿主 XlsxCanvasSheetView）。
 *
 * 播什么（都经 XlsxAnnouncer 防抖合并，按住方向键只播最后一格）：
 * - 活动格变了：地址、值，有公式带公式；多格选区再带区间。块没到时等下一帧（api.onFrame）再读。
 * - 切表：表名（首次挂载不播，网格根元素的 aria-label 已带表名）。
 * - 进入 / 退出编辑：订阅编辑草稿（XlsxCellDraftStore），只在有无草稿切换时播，打字不播。
 * - 选中浮动对象：类型 + 替代文本或对象名（从 session.layout 的 objects 里找，同一次缓存的布局，不多发请求）。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import type { XlsxCellDraftStore } from "../data/cellDraft";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxGridApi } from "../ui/gridTypes";
import { XLSX_A11Y_ANNOUNCE_DEBOUNCE_MS } from "./constants";
import {
  XlsxAnnouncer,
  describeCell,
  describeEdit,
  describeObject,
  describeSheet,
} from "./xlsxAnnounce";

/** 没有活动格 / 选区时的占位（行列 0 基，不会是负数）。 */
const NONE = -1;

export type XlsxLiveRegionProps = {
  gridApiRef: RefObject<XlsxGridApi | null>;
  session: XlsxSessionHandle;
  sheetId: string;
  sheetName: string;
  selection: XlsxSelection | null;
  draft: XlsxCellDraftStore;
};

export function XlsxLiveRegion({
  gridApiRef,
  session,
  sheetId,
  sheetName,
  selection,
  draft,
}: XlsxLiveRegionProps) {
  const { t } = useTranslation("editor");
  const [text, setText] = useState("");
  const announcer = useMemo(() => new XlsxAnnouncer(setText, XLSX_A11Y_ANNOUNCE_DEBOUNCE_MS), []);
  useEffect(() => () => announcer.dispose(), [announcer]);

  // 切表
  const firstSheet = useRef(true);
  useEffect(() => {
    if (firstSheet.current) {
      firstSheet.current = false;
      return;
    }
    announcer.push("sheet", describeSheet(t, sheetName));
  }, [announcer, sheetId, sheetName, t]);

  // 进入 / 退出编辑
  useEffect(() => {
    let editing = draft.get() !== null;
    return draft.subscribe(() => {
      const next = draft.get();
      if ((next !== null) === editing) return;
      editing = next !== null;
      announcer.push("edit", describeEdit(t, next));
    });
  }, [announcer, draft, t]);

  // 选中对象
  const objectId = selection?.object?.objectId ?? null;
  useEffect(() => {
    if (!objectId) return undefined;
    let alive = true;
    session
      .layout(sheetId)
      .then((layout) => {
        const object = layout.objects?.find((o) => o.id === objectId);
        if (alive && object) announcer.push("object", describeObject(t, object));
      })
      .catch(() => undefined); // 布局失败由网格报错，这里只是不播
    return () => {
      alive = false;
    };
  }, [announcer, objectId, session, sheetId, t]);

  // 活动格（选中对象时不播格子）
  const active = selection && !selection.object ? selection.active : null;
  const range = selection ? selection.ranges[selection.activeRange] : undefined;
  const row = active?.row ?? NONE;
  const col = active?.col ?? NONE;
  // 选区对象每次都是新建的，拆成数字做依赖，免得没变也重播
  const r0 = range?.r0 ?? NONE;
  const c0 = range?.c0 ?? NONE;
  const r1 = range?.r1 ?? NONE;
  const c1 = range?.c1 ?? NONE;
  useEffect(() => {
    if (row === NONE || col === NONE) return undefined;
    const block = r0 === NONE ? undefined : { r0, c0, r1, c1 };
    const tryAnnounce = (): boolean => {
      const api = gridApiRef.current;
      if (!api) return false;
      const message = describeCell(t, { row, col }, api.cellAt({ row, col }), block);
      if (message === null) return false;
      announcer.push("cell", message);
      return true;
    };
    if (tryAnnounce()) return undefined;
    // 块还没到（或网格 api 还没挂上）：每帧重试，读到就停
    const api = gridApiRef.current;
    if (!api) return undefined;
    const stop = api.onFrame(() => {
      if (tryAnnounce()) stop();
    });
    return stop;
  }, [announcer, gridApiRef, row, col, r0, c0, r1, c1, sheetId, t]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {text}
    </div>
  );
}
