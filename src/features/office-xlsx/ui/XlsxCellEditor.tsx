/**
 * 网格唯一能拿焦点的元素（设计附录 A.4、7.1～7.3，批 2）：一个常驻 textarea。
 * - 就绪：1×1 透明，value 恒为空（批 1 的 Ctrl+C 在 value 为空、没选中文字时才接手），只转交按键。
 * - 编辑：盖到正在编辑的格子上显示出来，滚动时每帧跟着挪；内容和编辑栏共用 XlsxCellDraftStore。
 * onKeyDown 顺序固定：组字中一律不处理 → handleEditKey → 就绪时才 api.handleNavKey。
 * 输入法：首个按键常是 keyCode 229（不进 editKeys），所以 compositionstart / 就绪时收到输入也开始「输入」。
 * 它也是保存后焦点的落脚点（officeFocusHomeProps）：focus 本身不进编辑，只有按键、双击、F2 进。
 * 失焦提交（flushOfficeEditing 靠它）；焦点去了编辑栏不提交，改由编辑栏接着编辑。
 * 公式点选（批 4，gridBridge.ts ④）：文本 / 光标变了报给 formulaPoint，keydown 先给它，点选按下引起的失焦不提交。
 * 公式引用着色：编辑公式时字设透明，批 4 的彩色字叠在同一位置（formulaColorLayer）。
 * 只读（大表入口、开发开关关着、没有编辑 context）时只做导航、复制、读屏。
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FocusEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { officeFocusHomeProps } from "../../office-save/officeEditorFocus";
import { XLSX_CANVAS_Z } from "../canvas/constants";
import type { XlsxCellDraft } from "../data/cellDraft";
import { beginEdit, commitEdit, draftHere, handleEditKey } from "../interaction/editKeymap";
import { cellRef } from "../model/xlsxModel";
import {
  FORMULA_COLOR_INPUT_CLASS,
  FormulaColorLayer,
  formulaColorEnabled,
} from "./formulaColorLayer";
import type { XlsxGridApi, XlsxRect } from "./gridTypes";
import { useFormulaPointSync } from "./useFormulaPointSync";
import { XLSX_FORMULA_BAR_ATTR, useXlsxEditing } from "./xlsxEditContext";

/** IME 组字时部分浏览器只给 keyCode 229。 */
const IME_PROCESS_KEY_CODE = 229;
const NO_SUBSCRIBE = () => () => undefined;
const NO_DRAFT = (): XlsxCellDraft | null => null;
/** 编辑框里一行的高度和每个字的估算宽度（按 text-body），只用来把框撑大，不影响提交内容。 */
const EDITOR_LINE_PX = 20;
const EDITOR_CHAR_PX = 8;
const EDITOR_PAD_PX = 16;

type XlsxCellEditorProps = {
  api: XlsxGridApi;
  readOnly: boolean;
};

/** 编辑中的格子在容器里的位置；滚动 / 缩放后每帧刷新，滚出可见区为 null。 */
function useDraftRect(api: XlsxGridApi, draft: XlsxCellDraft | null): XlsxRect | null {
  const [rect, setRect] = useState<XlsxRect | null>(null);
  const row = draft?.row;
  const col = draft?.col;
  useEffect(() => {
    if (row === undefined || col === undefined) {
      setRect(null);
      return undefined;
    }
    const update = () => {
      const next = api.cellRect({ row, col });
      setRect((prev) =>
        prev &&
        next &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.w === next.w &&
        prev.h === next.h
          ? prev
          : next,
      );
    };
    update();
    return api.onFrame(update);
  }, [api, row, col]);
  return rect;
}

export function XlsxCellEditor({ api, readOnly }: XlsxCellEditorProps) {
  const { t } = useTranslation("editor");
  const editing = useXlsxEditing();
  const canEdit = !readOnly && editing !== null;
  const draft = useSyncExternalStore(
    editing?.draft.subscribe ?? NO_SUBSCRIBE,
    editing?.draft.get ?? NO_DRAFT,
  );
  const here = canEdit && draft && draft.sheetId === api.sheetId ? draft : null;
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const rect = useDraftRect(api, here);
  const active = api.selection().active;
  const [composing, setComposing] = useState(false);
  const point = canEdit ? editing?.formulaPoint : undefined;
  const syncPoint = useFormulaPointSync(
    point,
    here?.from === "cell" ? here : null,
    draft !== null,
    areaRef,
    (text) => editing?.draft.setText(text),
  );

  // 选区移到了别的格子（点了别处、批 3 / 4 改了选区）：按 Excel 习惯提交
  useEffect(() => {
    if (!editing) return;
    const current = draftHere({ api, editing });
    if (current && (current.row !== active.row || current.col !== active.col)) {
      commitEdit({ api, editing }, null);
    }
  }, [active.row, active.col, api, editing]);

  // F2 / 双击带原值进入时光标放到末尾；编辑栏发起的编辑不抢焦点
  // 只在进入编辑那一刻挪光标（key 变了才跑），打字过程中不动
  const startedKey = here ? `${here.row}:${here.col}:${here.mode}:${here.from}` : null;
  const caretToEnd = here !== null && here.from === "cell" && here.mode === "edit";
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area || !startedKey || !caretToEnd) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
  }, [startedKey, caretToEnd]);

  // 双击格子：带原值进入编辑（网格指针层没有双击回调，这里在根元素上听）
  useEffect(() => {
    const root = api.rootElement();
    if (!root || !editing || !canEdit) return undefined;
    const onDoubleClick = (event: MouseEvent) => {
      if (event.target === areaRef.current || draftHere({ api, editing })) return;
      if (api.selection().object) return;
      beginEdit({ api, editing }, true);
    };
    root.addEventListener("dblclick", onDoubleClick);
    return () => root.removeEventListener("dblclick", onDoubleClick);
  }, [api, canEdit, editing]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === IME_PROCESS_KEY_CODE) return;
    if (point && here?.from === "cell" && point.handleKey(native)) {
      event.preventDefault();
      return;
    }
    if (canEdit && editing) {
      const result = handleEditKey(native, { api, editing, textarea: areaRef.current });
      if (result === "prevent") event.preventDefault();
      if (result !== null || draftHere({ api, editing })) return;
    }
    if (api.handleNavKey(native)) event.preventDefault();
  };

  const startTyping = () => {
    setComposing(true);
    if (canEdit && editing && !draftHere({ api, editing })) beginEdit({ api, editing }, false);
  };

  const onChange = (value: string) => {
    if (!canEdit || !editing) return;
    if (!draftHere({ api, editing })) {
      if (value === "") return;
      beginEdit({ api, editing }, false, value);
      return;
    }
    editing.draft.setText(value);
  };

  const onBlur = (event: FocusEvent<HTMLTextAreaElement>) => {
    if (!editing || !here || here.from !== "cell") return;
    if (point?.isActive()) return; // 点选按下引起的失焦，批 4 会经 apply 把焦点还回来
    const next = event.relatedTarget;
    if (next instanceof HTMLElement && next.closest(`[${XLSX_FORMULA_BAR_ATTR}]`)) {
      editing.draft.set({ ...here, from: "bar" });
      return;
    }
    commitEdit({ api, editing }, null);
  };

  const shown = here && here.from === "cell" && rect;
  const lines = here ? here.text.split("\n") : [];
  const longest = Math.max(0, ...lines.map((line) => line.length));
  const underlay = canEdit ? editing?.formulaUnderlay : undefined;
  const colored = formulaColorEnabled(underlay, Boolean(shown), here?.text ?? "", composing);
  const box = shown
    ? {
        zIndex: XLSX_CANVAS_Z.EDITOR,
        left: rect.x - 1,
        top: rect.y - 1,
        minWidth: rect.w + 2,
        width: Math.max(rect.w + 2, longest * EDITOR_CHAR_PX + EDITOR_PAD_PX),
        height: Math.max(rect.h + 2, lines.length * EDITOR_LINE_PX + 6),
      }
    : { zIndex: XLSX_CANVAS_Z.EDITOR };
  return (
    <>
      <textarea
        ref={areaRef}
        {...officeFocusHomeProps}
        aria-label={t("office.xlsxCanvas.cellInput", { ref: cellRef(active.row, active.col) })}
        aria-readonly={!canEdit}
        readOnly={!canEdit}
        spellCheck={false}
        autoComplete="off"
        value={here?.text ?? ""}
        onChange={(event) => onChange(event.currentTarget.value)}
        onCompositionStart={startTyping}
        onCompositionEnd={() => setComposing(false)}
        onSelect={syncPoint}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        className={
          shown
            ? `absolute resize-none overflow-hidden whitespace-pre-wrap border-2 border-brand-500 bg-surface px-1 text-body shadow-md outline-none ${colored ? FORMULA_COLOR_INPUT_CLASS : "text-fg"}`
            : "absolute left-0 top-0 h-px w-px resize-none overflow-hidden border-0 p-0 opacity-0 outline-none"
        }
        style={box}
      />
      {colored && underlay ? (
        <FormulaColorLayer
          render={underlay}
          text={here?.text ?? ""}
          className="absolute whitespace-pre-wrap break-words border-2 px-1 text-body"
          style={box}
        />
      ) : null}
    </>
  );
}
