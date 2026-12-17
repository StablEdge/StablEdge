/**
 * 名称框 + 编辑栏（设计 7.5，批 2）：显示活动格的原文（公式带 =），点进去就带原值开始编辑。
 * 和格内编辑框共用 XlsxCellDraftStore：两边任一边打字，另一边同步显示。
 * Enter / Tab 提交并移动、Esc 取消，之后焦点回到格子（保存后焦点落脚点）。失焦到格子以外的地方也提交。
 * 右侧的保存按钮等由调用方经 trailing 放进来。公式点选同格内编辑框（useFormulaPointSync）。
 * 编辑公式时引用着色：字透明，彩色字叠在上面、横向滚动跟着输入框（formulaColorLayer）。
 */
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";

import { ResponsiveToolbar } from "../../../shared/ui/toolbar";
import { focusOfficeEditorHome, officeEditorOf } from "../../office-save/officeEditorFocus";
import { cellEditText } from "../data/cellCommit";
import { rangeText } from "../data/editOps";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import { beginEdit, commitEdit, draftHere } from "../interaction/editKeymap";
import type { XlsxSelection } from "../interaction/selectionTypes";
import {
  FORMULA_COLOR_INPUT_CLASS,
  FormulaColorLayer,
  formulaColorEnabled,
  syncFormulaColorScroll,
} from "./formulaColorLayer";
import type { XlsxGridApi } from "./gridTypes";
import { useFormulaPointSync } from "./useFormulaPointSync";
import { XLSX_FORMULA_BAR_ATTR, type XlsxEditing } from "./xlsxEditContext";

type XlsxFormulaBarProps = {
  session: XlsxSessionHandle;
  sheetId: string;
  selection: XlsxSelection | null;
  gridApiRef: RefObject<XlsxGridApi | null>;
  editing: XlsxEditing;
  /** 编辑失败提示（下一次成功的编辑清掉）。 */
  editError: string;
  trailing?: ReactNode;
};

/** 块缓存每变一次（新块到了、编辑补丁落地）就重渲染，让编辑栏跟着刷新活动格的原文。 */
function useBlockRefresh(session: XlsxSessionHandle): void {
  const [, bump] = useReducer((count: number) => count + 1, 0);
  useEffect(() => session.blockCache.subscribe(bump), [session]);
}

export function XlsxFormulaBar(props: XlsxFormulaBarProps) {
  const { session, sheetId, selection, gridApiRef, editing, editError, trailing } = props;
  const { t } = useTranslation("editor");
  useBlockRefresh(session);
  const draft = useSyncExternalStore(editing.draft.subscribe, editing.draft.get);
  const api = gridApiRef.current;
  const active = selection?.active ?? { row: 0, col: 0 };
  const activeRange = selection?.ranges[selection.activeRange];
  const nameText = activeRange ? rangeText(activeRange) : rangeText({ r0: 0, c0: 0, r1: 0, c1: 0 });
  const here = draft && draft.sheetId === sheetId ? draft : null;
  const shownText = here ? here.text : api ? cellEditText(api.cellAt(active)) : "";
  const inputRef = useRef<HTMLInputElement | null>(null);
  const point = editing.formulaPoint;
  const syncPoint = useFormulaPointSync(
    point,
    here?.from === "bar" ? here : null,
    draft !== null,
    inputRef,
    (text) => editing.draft.setText(text),
  );
  const [composing, setComposing] = useState(false);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const colored = formulaColorEnabled(editing.formulaUnderlay, here !== null, shownText, composing);
  const syncScroll = () => syncFormulaColorScroll(inputRef.current, layerRef.current);
  // 文字变了输入框可能自己滚了（光标跟随），彩色层跟上
  useLayoutEffect(() => {
    if (colored) syncFormulaColorScroll(inputRef.current, layerRef.current);
  }, [colored, shownText]);

  const backToCell = (input: HTMLElement) => focusOfficeEditorHome(officeEditorOf(input));

  const onFocus = () => {
    const current = gridApiRef.current;
    if (!current) return;
    const existing = draftHere({ api: current, editing });
    if (existing) editing.draft.set({ ...existing, from: "bar", mode: "edit" });
    else beginEdit({ api: current, editing }, true, "", "bar");
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const native = event.nativeEvent;
    if (native.isComposing) return;
    if (point && here?.from === "bar" && point.handleKey(native)) {
      event.preventDefault();
      return;
    }
    const current = gridApiRef.current;
    if (!current) return;
    const input = event.currentTarget;
    if (event.key === "Escape") {
      event.preventDefault();
      editing.draft.set(null);
      backToCell(input);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      const move =
        event.key === "Enter"
          ? event.shiftKey
            ? "up"
            : "down"
          : event.shiftKey
            ? "left"
            : "right";
      commitEdit(
        { api: current, editing },
        move,
        event.key === "Enter" && (event.ctrlKey || event.metaKey),
      );
      backToCell(input);
    }
  };

  const onBlur = () => {
    if (point?.isActive()) return; // 点选按下引起的失焦不提交
    const current = gridApiRef.current;
    const existing = current ? draftHere({ api: current, editing }) : null;
    // 焦点回到格子（Enter / Esc 之后）时草稿已经处理过；去了别处才在这里提交
    if (current && existing?.from === "bar") commitEdit({ api: current, editing }, null);
  };

  return (
    <ResponsiveToolbar
      {...{ [XLSX_FORMULA_BAR_ATTR]: "" }}
      className="shrink-0 gap-2 border-b border-line bg-surface-elevated px-3 py-1.5"
    >
      <span
        aria-label={t("office.xlsxCanvas.nameBox")}
        className="w-24 shrink-0 truncate rounded-md border border-line bg-surface px-2 py-1 text-center text-caption text-fg-secondary"
      >
        {nameText}
      </span>
      <div className="relative min-w-48 flex-1">
        <input
          ref={inputRef}
          aria-label={t("office.xlsxCanvas.formulaBar")}
          value={shownText}
          onFocus={onFocus}
          onSelect={() => {
            syncPoint();
            syncScroll();
          }}
          onScroll={syncScroll}
          onChange={(event) => editing.draft.setText(event.currentTarget.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          spellCheck={false}
          autoComplete="off"
          placeholder={t("office.xlsx.formulaPlaceholder")}
          className={`w-full rounded-md border border-line bg-surface px-2 py-1 text-body outline-none focus:border-brand-400 ${colored ? FORMULA_COLOR_INPUT_CLASS : "text-fg"}`}
        />
        {colored && editing.formulaUnderlay ? (
          <FormulaColorLayer
            render={editing.formulaUnderlay}
            text={shownText}
            singleLine
            layerRef={layerRef}
            className="absolute inset-0 rounded-md border px-2 py-1 text-body"
          />
        ) : null}
      </div>
      {editError ? (
        <span
          role="alert"
          className="max-w-[40%] shrink truncate text-caption text-warning"
          title={editError}
        >
          {editError}
        </span>
      ) : null}
      {trailing}
    </ResponsiveToolbar>
  );
}
