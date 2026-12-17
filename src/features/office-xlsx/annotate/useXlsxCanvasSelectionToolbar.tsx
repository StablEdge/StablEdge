/**
 * Canvas 编辑器（开发开关打开时的编辑视图、4 万格以上默认进的只读视图）接入选区工具栏。
 * 与旧网格一样只交快照、带引用复制、画高亮；浮条与底栏在 features/editor/selection-toolbar。
 *
 * 快照在网格里按下又松开（或松键）后读一次：活动块没变沿用旧对象；变了先向 worker 取这块的文字
 * （rangeText，含草稿、套过数字格式），取回来再弹浮条。块太大不取，文字用「表名 A1:B2」代替，
 * Agent 凭引用里的 locator 自己去读。只选中一个格子（含合并格）、正在编辑格子、选中浮动对象时不出浮条。
 *
 * 右键入口（单格也能用）：编辑视图把引用五项并进批 3 的菜单，点了调 runCommand；只读视图没有批 3
 * 的菜单，用这里的 onContextMenu 弹自己的菜单。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { formatOfficeLocator } from "../../../components/Chat/chatInput";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import {
  EditorAnnotationBatchBar,
  EditorSelectionToolbar,
  useEditorAnnotationSession,
  type EditorSelectionSnapshot,
} from "../../editor/selection-toolbar";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import { menuSelectionForHit, menuSelectionOf } from "../tools/hitSelection";
import type { XlsxAnnotateCommand } from "../tools/toolTypes";
import type { XlsxCanvasGridProps, XlsxGridApi, XlsxOverlayDecoration } from "../ui/gridTypes";
import { XLSX_TOOLBAR_TEXT_MAX_CELLS } from "./constants";
import { canvasAnnotationDecoration } from "./xlsxAnnotationMarks";
import {
  canvasActiveRange,
  canvasIsSingleCell,
  canvasRangeToSelection,
  canvasSelectionLocator,
  canvasSelectionRect,
} from "./xlsxCanvasSelection";
import { copyXlsxSelection } from "./xlsxClipboardRef";
import { xlsxLocatorReference } from "./xlsxSelectionRef";
import type { XlsxAnnotationAnchor } from "./useXlsxGridSelectionToolbar";
import { useXlsxSelectionMenu } from "./useXlsxSelectionMenu";

type Snapshot = EditorSelectionSnapshot<XlsxAnnotationAnchor>;

export type XlsxCanvasToolbarOptions = {
  session: XlsxSessionHandle;
  sheetId: string;
  sheetName: string;
  gridApiRef: RefObject<XlsxGridApi | null>;
  isEditing: () => boolean;
  /** 网格已有的装饰（批 3 / 批 4），标注装饰追加在后面一起交给网格。 */
  baseDecorations?: XlsxOverlayDecoration[];
};

function sameAnchor(a: XlsxAnnotationAnchor, b: XlsxAnnotationAnchor): boolean {
  const { range: x } = a;
  const { range: y } = b;
  return (
    a.sheetId === b.sheetId &&
    x.minRow === y.minRow &&
    x.maxRow === y.maxRow &&
    x.minCol === y.minCol &&
    x.maxCol === y.maxCol
  );
}

async function rangeText(
  session: XlsxSessionHandle,
  api: XlsxGridApi,
  selection: XlsxSelection,
): Promise<string | null> {
  const range = canvasActiveRange(selection);
  if (!range) return null;
  const cells = (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
  if (cells > XLSX_TOOLBAR_TEXT_MAX_CELLS) return null;
  const result = await session.query({ kind: "rangeText", sheetId: api.sheetId, ranges: [range] });
  return result.kind === "rangeText" ? result.tsv : null;
}

type SnapshotInput = {
  session: XlsxSessionHandle;
  sheetId: string;
  sheetName: string;
  workspaceRoot: string | null;
};

function anchorOf(sheetId: string, selection: XlsxSelection): XlsxAnnotationAnchor | null {
  const range = canvasActiveRange(selection);
  return range ? { sheetId, range: canvasRangeToSelection(range) } : null;
}

/** 取文字（太大就用「表名 A1:B2」）、拼引用、算矩形；浮条和右键菜单共用。 */
async function buildSnapshot(
  input: SnapshotInput,
  api: XlsxGridApi,
  selection: XlsxSelection,
): Promise<Snapshot | null> {
  const sheet = { sheetId: input.sheetId, name: input.sheetName };
  const locator = canvasSelectionLocator(selection, sheet);
  const anchor = anchorOf(input.sheetId, selection);
  if (!locator || !anchor) return null;
  const tsv = await rangeText(input.session, api, selection).catch(() => null);
  const rect = canvasSelectionRect(api, selection);
  if (!rect) return null;
  const text = tsv ?? formatOfficeLocator(locator);
  const ref = xlsxLocatorReference(locator, {
    path: input.session.path,
    workspaceRoot: input.workspaceRoot,
    text,
  });
  return { rect, text, ref, anchor };
}

/**
 * 网格里按下又松开、或按住 Shift 扩选松键后读一次（拖动中不读）；不带 Shift 的按键（方向键移动、
 * 开始输入）先收掉浮条，免得它停在旧位置。
 */
function useSettleListener(
  gridApiRef: RefObject<XlsxGridApi | null>,
  onSettle: () => void,
  onClear: () => void,
) {
  const settleRef = useRef(onSettle);
  settleRef.current = onSettle;
  const clearRef = useRef(onClear);
  clearRef.current = onClear;
  useEffect(() => {
    let inGrid = false;
    const inside = (target: EventTarget | null) => {
      const root = gridApiRef.current?.rootElement();
      return !!root && target instanceof Node && root.contains(target);
    };
    const onPointerDown = (event: PointerEvent) => {
      inGrid = event.button === 0 && inside(event.target);
    };
    const onPointerUp = () => {
      if (!inGrid) return;
      inGrid = false;
      window.setTimeout(() => settleRef.current(), 0);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!inside(event.target)) return;
      if (event.shiftKey) settleRef.current();
      else clearRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [gridApiRef]);
}

export function useXlsxCanvasSelectionToolbar(options: XlsxCanvasToolbarOptions) {
  // 表名在松手读选区时从 inputRef 取最新的，这里不解构
  const { session, sheetId, gridApiRef, baseDecorations } = options;
  const annotations = useEditorAnnotationSession<XlsxAnnotationAnchor>(session.path);
  const menu = useXlsxSelectionMenu<XlsxAnnotationAnchor>();
  const { open: openMenu, run: runMenu } = menu;
  const workspaceRoot = useWorkspaceStore((s) => s.state?.active_workspace?.path ?? null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const readSeq = useRef(0);
  const inputRef = useRef({ ...options, workspaceRoot });
  inputRef.current = { ...options, workspaceRoot };
  const clearSnapshot = useCallback(() => {
    readSeq.current += 1;
    setSnapshot(null);
  }, []);

  useSettleListener(
    gridApiRef,
    () => {
      const seq = ++readSeq.current;
      const input = inputRef.current;
      const api = input.gridApiRef.current;
      const selection = api?.selection();
      const anchor = selection ? anchorOf(input.sheetId, selection) : null;
      // 只在选中两格以上时弹（同 Word 拖选才弹）；单击格子是挤光标、准备输入
      if (
        !api ||
        !selection ||
        !anchor ||
        input.isEditing() ||
        canvasIsSingleCell(api, selection)
      ) {
        setSnapshot(null);
        return;
      }
      const prev = snapshotRef.current;
      if (prev && sameAnchor(prev.anchor, anchor)) return;
      void buildSnapshot(input, api, selection).then((next) => {
        if (seq === readSeq.current) setSnapshot(next);
      });
    },
    clearSnapshot,
  );

  // 换表 / 换文件：丢掉旧快照，在途的取数作废
  useEffect(() => clearSnapshot(), [clearSnapshot, sheetId, session.path]);

  /** 批 3 菜单里的引用五项：菜单已把选区定好（点在选区外先选中那一格），按网格当前选区做。 */
  const runCommand = useCallback(
    (command: XlsxAnnotateCommand) => {
      const input = inputRef.current;
      const api = input.gridApiRef.current;
      if (!api) return;
      void buildSnapshot(input, api, api.selection()).then((next) => {
        if (next) runMenu(command, next);
      });
    },
    [runMenu],
  );

  /** 只读视图的右键（只管格子）：点在选区外先选中那一格，取好快照再弹引用菜单。 */
  const onContextMenu = useCallback<NonNullable<XlsxCanvasGridProps["onContextMenu"]>>(
    (hit, point) => {
      const input = inputRef.current;
      const api = input.gridApiRef.current;
      if (!api || hit.area !== "cell") return;
      // 格子命中不用行列总数（只有点行号列头时才要）
      const picked = menuSelectionForHit(api.selection(), hit, { rowCount: 0, colCount: 0 });
      if (!picked) return;
      if (picked.dispatch) api.dispatch(picked.dispatch);
      const selection = picked.dispatch ? menuSelectionOf(picked) : api.selection();
      clearSnapshot();
      void buildSnapshot(input, api, selection).then((next) => {
        if (next) openMenu(point, next);
      });
    },
    [clearSnapshot, openMenu],
  );

  const copy = useCallback(() => {
    const current = snapshotRef.current;
    return current ? copyXlsxSelection(current.text, current.ref) : false;
  }, []);
  // 网格的滚动层在根元素里面：拿滚动层里的占位块当根，滚动层一滚（它包含占位块）就收起浮条。
  const scrollRootRef = useMemo(
    () => ({
      get current(): HTMLElement | null {
        const spacer = gridApiRef.current?.rootElement()?.firstElementChild?.firstElementChild;
        return spacer instanceof HTMLElement ? spacer : null;
      },
    }),
    [gridApiRef],
  );

  const decorations = useMemo(() => {
    const marks = annotations.annotations.map((item) => ({
      id: item.id,
      sheetId: item.anchor.sheetId,
      range: item.anchor.range,
      color: item.color,
    }));
    const mine = canvasAnnotationDecoration(marks, sheetId);
    return mine ? [...(baseDecorations ?? []), mine] : baseDecorations;
  }, [annotations.annotations, baseDecorations, sheetId]);

  const toolbar = (
    <EditorSelectionToolbar
      selection={snapshot}
      session={annotations}
      copy={copy}
      onDone={clearSnapshot}
      scrollRootRef={scrollRootRef}
      handleRef={menu.handleRef}
    />
  );
  const batchBar = <EditorAnnotationBatchBar session={annotations} />;
  return {
    toolbar,
    menu: menu.menu,
    batchBar,
    decorations,
    canQuote: menu.canQuote,
    runCommand,
    onContextMenu,
  };
}
