/**
 * 旧网格（默认编辑器，4 万格以下）接入选区工具栏：交选区快照、带引用复制、按标注清单画高亮。
 * 浮条、写备注、引用到对话、新建对话、待提交底栏都在 features/editor/selection-toolbar 里。
 *
 * 快照只在一次拖选松手后读（XlsxGrid 调 selectionEvents.onSettled），拖动中不跟；范围没变就沿用旧对象，
 * 这样双击进编辑、点回同一格时浮条不会反复弹出。右键（onMenu）对当前选区弹引用菜单，单格也弹。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { OfficeReference } from "../../../entities/chat";
import {
  EditorAnnotationBatchBar,
  EditorSelectionToolbar,
  useEditorAnnotationSession,
  type EditorSelectionSnapshot,
} from "../../editor/selection-toolbar";
import { isEditableTarget, type XlsxSelectionRange } from "../ui/xlsxGridUtils";
import type { XlsxAnnotationMark } from "./xlsxAnnotationMarks";
import { copyXlsxSelection } from "./xlsxClipboardRef";
import { xlsxSelectionRect } from "./xlsxSelectionRect";
import { useXlsxSelectionMenu } from "./useXlsxSelectionMenu";

/** 一条 Excel 标注的定位：哪张表的哪块区域（0 基）。 */
export type XlsxAnnotationAnchor = { sheetId: string; range: XlsxSelectionRange };

/** 网格松手时交出的选区；grid 是网格元素（算矩形，也当滚动判断的根）。 */
export type XlsxGridSettledSelection = {
  sheetId: string;
  range: XlsxSelectionRange;
  text: string;
  ref: OfficeReference | null;
  grid: HTMLElement;
};

/** 网格调它；读选区放到下一轮事件循环，等松手前最后一次拖选的状态落定。 */
export type XlsxSelectionSettledHandler = (read: () => XlsxGridSettledSelection | null) => void;

/** 网格上右键：右键点在选区外时网格已先选中那一格，read 读到的就是菜单要对的区域。 */
export type XlsxSelectionMenuHandler = (
  event: ReactMouseEvent,
  read: () => XlsxGridSettledSelection | null,
) => void;

export type XlsxGridSelectionEvents = {
  onSettled: XlsxSelectionSettledHandler;
  onMenu: XlsxSelectionMenuHandler;
};

type Snapshot = EditorSelectionSnapshot<XlsxAnnotationAnchor>;

function isSingleCell(range: XlsxSelectionRange): boolean {
  return range.minRow === range.maxRow && range.minCol === range.maxCol;
}

function sameAnchor(a: XlsxAnnotationAnchor, b: XlsxAnnotationAnchor): boolean {
  return (
    a.sheetId === b.sheetId &&
    a.range.minRow === b.range.minRow &&
    a.range.maxRow === b.range.maxRow &&
    a.range.minCol === b.range.minCol &&
    a.range.maxCol === b.range.maxCol
  );
}

export function useXlsxGridSelectionToolbar(path: string, activeSheetId: string) {
  const session = useEditorAnnotationSession<XlsxAnnotationAnchor>(path);
  const menu = useXlsxSelectionMenu<XlsxAnnotationAnchor>();
  const { open: openMenu } = menu;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const scrollRootRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const onSelectionSettled = useCallback<XlsxSelectionSettledHandler>((read) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const info = read();
      // 只在选中两格以上时弹（同 Word 拖选才弹）；单击格子是挤光标、准备输入
      const multi = info && !isSingleCell(info.range);
      const rect = info && multi ? xlsxSelectionRect(info.grid, info.range) : null;
      if (!info || !rect) {
        setSnapshot(null);
        return;
      }
      scrollRootRef.current = info.grid;
      const anchor = { sheetId: info.sheetId, range: info.range };
      setSnapshot((prev) =>
        prev && sameAnchor(prev.anchor, anchor)
          ? prev
          : { rect, text: info.text, ref: info.ref, anchor },
      );
    }, 0);
  }, []);

  const onMenu = useCallback<XlsxSelectionMenuHandler>(
    (event, read) => {
      // 格内编辑框里保留系统菜单（剪切、粘贴文字）
      if (isEditableTarget(event.target)) return;
      const info = read();
      const rect = info ? xlsxSelectionRect(info.grid, info.range) : null;
      if (!info || !rect) return;
      event.preventDefault();
      scrollRootRef.current = info.grid;
      const anchor = { sheetId: info.sheetId, range: info.range };
      openMenu(
        { x: event.clientX, y: event.clientY },
        { rect, text: info.text, ref: info.ref, anchor },
      );
    },
    [openMenu],
  );
  const selectionEvents = useMemo<XlsxGridSelectionEvents>(
    () => ({ onSettled: onSelectionSettled, onMenu }),
    [onMenu, onSelectionSettled],
  );

  useEffect(() => setSnapshot(null), [activeSheetId, path]);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(() => {
    const current = snapshotRef.current;
    return current ? copyXlsxSelection(current.text, current.ref) : false;
  }, []);
  // 标注 / 提交完：丢掉快照，下次点同一块也能再弹出来。
  const done = useCallback(() => setSnapshot(null), []);

  const marks = useMemo<XlsxAnnotationMark[]>(
    () =>
      session.annotations.map((item) => ({
        id: item.id,
        sheetId: item.anchor.sheetId,
        range: item.anchor.range,
        color: item.color,
      })),
    [session.annotations],
  );

  const toolbar = (
    <EditorSelectionToolbar
      selection={snapshot}
      session={session}
      copy={copy}
      onDone={done}
      scrollRootRef={scrollRootRef}
      handleRef={menu.handleRef}
    />
  );
  const batchBar = <EditorAnnotationBatchBar session={session} />;
  return { toolbar, menu: menu.menu, batchBar, gridProps: { annotations: marks, selectionEvents } };
}
