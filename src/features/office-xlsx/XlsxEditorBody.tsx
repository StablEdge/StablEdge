import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { OfficeOpenExternalButton } from "../../components/editor/office/OfficeOpenExternalButton";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { invokeCmd } from "../../platform/invoke";
import { DENSITY_FIXED_CLASS } from "../../shared/theme/constants";
import { ResponsiveToolbar } from "../../shared/ui/toolbar";
import { isRemoteWorkspacePath } from "../../stores/remoteWorkspacePath";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { OFFICE_DOC_KIND } from "../office-save/constants";
import { OfficeSaveControls } from "../office-save/OfficeSaveControls";
import { useOfficeEditSession } from "../office-save/useOfficeEditSession";
import { useXlsxCanvasChoice } from "./data/useXlsxCanvasChoice";
import { useXlsxSession } from "./data/useXlsxSession";
import { useXlsxGridSelectionToolbar } from "./annotate/useXlsxGridSelectionToolbar";
import {
  buildXlsxChangeSet,
  cellEditValue,
  cloneXlsxModel,
  getXlsxCell,
  updateXlsxCell,
  type XlsxModel,
} from "./model/xlsxModel";
import { XLSX_LEGACY_EDITOR_ENABLED } from "./constants";
import { XlsxGrid } from "./ui/XlsxGrid";
import { XlsxOpenFailed } from "./ui/XlsxOpenFailed";
import { XlsxCanvasDevFrame } from "./XlsxCanvasDevFrame";
import { XlsxCanvasSheetView } from "./XlsxCanvasSheetView";
import { useXlsxCanvasEnabled } from "./xlsxCanvasDevSwitch";
import { useXlsxLegacyTab } from "./xlsxLegacyTabs";
import { switchXlsxTabToLegacy } from "./xlsxSwitchToLegacy";
import { XlsxUseLegacyButton } from "./ui/XlsxUseLegacyButton";

interface XlsxEditorBodyProps {
  path: string;
  dataUrl: string | null;
}

/**
 * XLSX 编辑入口（设计附录 A.6）：开关开着时走 Canvas 可编辑；开关关着时超过 XLSX_CANVAS_READONLY_MIN_CELLS 格的
 * 工作簿用 Canvas 只读打开，其余用旧编辑器。切回按标签记录（xlsxLegacyTabs.ts），本标签关掉之前不再切回来。
 * - 手动「切回旧编辑器」只在 XLSX_LEGACY_EDITOR_ENABLED 为 true 时给（onUseLegacy）；
 * - 静默兜底（onFallback，用户 11-24 定）：远端 SSH 工作区的路径不试 Canvas（Canvas 会话只认本机路径），
 *   Canvas 会话因路径不在允许范围内被拒（OFFICE_PATH_DENIED）时改用旧编辑器，都不提示、不出现切换字样。
 *   沿用切回链路（xlsxSwitchToLegacy.ts）：先从磁盘重读成 data URL，再交给旧编辑器。
 */
export function XlsxEditorBody(props: XlsxEditorBodyProps) {
  const { path } = props;
  const legacy = useXlsxLegacyTab(path);
  const canvasOn = useXlsxCanvasEnabled();
  const remote = useWorkspaceStore((s) => isRemoteWorkspacePath(path, s));
  const toLegacy = useCallback(() => void switchXlsxTabToLegacy(path), [path]);
  const onUseLegacy = XLSX_LEGACY_EDITOR_ENABLED ? toLegacy : undefined;
  let body: ReactNode;
  if (legacy === "loading") body = <XlsxLoading />;
  else if (legacy === "ready") body = <XlsxLegacyEditorBody {...props} />;
  else if (remote) body = <XlsxSilentFallback onFallback={toLegacy} />;
  else if (canvasOn) {
    body = (
      <XlsxCanvasEditorBody key="dev" path={path} onFallback={toLegacy} onUseLegacy={onUseLegacy} />
    );
  } else {
    body = (
      <XlsxCanvasEditorBody path={path} auto onFallback={toLegacy} onUseLegacy={onUseLegacy} />
    );
  }
  return <XlsxCanvasDevFrame>{body}</XlsxCanvasDevFrame>;
}

/** 静默改用旧编辑器：只显示加载中，切换链路重读完就是旧编辑器。 */
function XlsxSilentFallback({ onFallback }: { onFallback: () => void }) {
  useEffect(() => {
    onFallback();
  }, [onFallback]);
  return <XlsxLoading />;
}

function XlsxCanvasEditorBody({
  path,
  auto = false,
  onFallback,
  onUseLegacy,
}: {
  path: string;
  /** 开关关着：先探测大小，不够大（或探测失败）就交给旧编辑器。 */
  auto?: boolean;
  /** 自动改用旧编辑器（不显示任何切换入口）。 */
  onFallback: () => void;
  /** 用户手动切回；没传就不显示任何「切回旧编辑器」按钮。 */
  onUseLegacy?: () => void;
}) {
  const { t } = useTranslation("editor");
  const { handle, error, errorCode } = useXlsxSession(path);
  const choice = useXlsxCanvasChoice(auto ? handle : null, auto ? error : null);
  // 受限模式下工作区和白名单以外的文件：Canvas 会话打不开、旧编辑器能开
  const denied = errorCode === ERROR_CODE.OFFICE_PATH_DENIED;
  const fallback = denied || (auto && choice === "legacy");
  useEffect(() => {
    if (fallback) onFallback();
  }, [fallback, onFallback]);
  if (fallback || (auto && choice !== "canvas")) return <XlsxLoading />;
  if (error) return <XlsxOpenFailed path={path} error={error} onUseLegacy={onUseLegacy} />;
  if (!handle) return <XlsxLoading />;
  return (
    <div className="flex h-full flex-col">
      {auto ? (
        <div className="flex shrink-0 items-center gap-3 border-b border-line bg-surface-elevated px-3 py-2 text-caption text-fg-secondary">
          <span className="min-w-0 flex-1">{t("office.xlsxCanvas.largeReadOnlyNotice")}</span>
          {onUseLegacy ? <XlsxUseLegacyButton onClick={onUseLegacy} /> : null}
          <OfficeOpenExternalButton path={path} label={t("office.xlsx.openSystem")} />
        </div>
      ) : null}
      {/* 只有 Canvas 开关开着（auto 为 false）时可编辑；开关关着时超过 4 万格的入口一律只读。 */}
      <XlsxCanvasSheetView
        session={handle}
        readOnly={auto}
        onUseLegacy={auto ? undefined : onUseLegacy}
      />
    </div>
  );
}

function XlsxLoading() {
  const { t } = useTranslation("editor");
  return (
    <div className="flex h-full items-center justify-center gap-2 text-body text-fg-muted">
      <Loader2 size={16} className="animate-spin" /> {t("office.xlsx.loading")}
    </div>
  );
}

/**
 * 旧 XLSX 编辑容器（DOM 网格），批 2 换掉旧网格时移除。未保存标记、切标签草稿、Ctrl+S 与保存见
 * `useOfficeEditSession`（保存仍走既有 `office_save_xlsx`）。
 */
function XlsxLegacyEditorBody({ path, dataUrl }: XlsxEditorBodyProps) {
  const { t } = useTranslation("editor");
  const [activeSheetId, setActiveSheetId] = useState("");
  const [selectedRef, setSelectedRef] = useState("A1");
  const [formulaDraft, setFormulaDraft] = useState("");
  const workspaceRoot = useWorkspaceStore((s) => s.state?.active_workspace?.path ?? null);
  const session = useOfficeEditSession<XlsxModel>({
    path,
    kind: OFFICE_DOC_KIND.XLSX,
    dataUrl,
    load: (url) =>
      invokeCmd(CMD.OFFICE_XLSX_INSPECT, { request: { path, data_url: url, thread_id: null } }),
    clone: cloneXlsxModel,
    buildChangeSet: buildXlsxChangeSet,
    noBinaryMessage: t("office.xlsx.noBinary"),
    onLoaded: (loaded) => {
      setActiveSheetId(loaded.sheets[0]?.sheetId ?? "");
      setSelectedRef("A1");
    },
  });
  const { model, setModel, error, pendingCount } = session;
  const activeSheet =
    model?.sheets.find((sheet) => sheet.sheetId === activeSheetId) ?? model?.sheets[0];
  const selectedCell = activeSheet ? getXlsxCell(activeSheet, selectedRef) : null;
  // 选区工具栏：复制 / 标注 / 引用到对话 / 新建对话；标注只在本次打开里，不写文件。
  const selectionToolbar = useXlsxGridSelectionToolbar(path, activeSheet?.sheetId ?? "");

  useEffect(() => {
    setFormulaDraft(cellEditValue(selectedCell));
  }, [selectedCell, selectedRef]);

  const updateActiveCell = (value: string) => {
    if (!activeSheet) return;
    setModel((prev) =>
      prev ? updateXlsxCell(prev, activeSheet.sheetId, selectedRef, value) : prev,
    );
  };

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-body text-warning">
          {t("office.xlsx.parseFailed")}：{error}
        </p>
        <OfficeOpenExternalButton path={path} label={t("office.xlsx.openSystem")} size="md" />
      </div>
    );
  }

  if (!model) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-body text-fg-muted">
        <Loader2 size={16} className="animate-spin" /> {t("office.xlsx.loading")}
      </div>
    );
  }

  return (
    <div {...session.containerProps} className="flex h-full flex-col">
      <ResponsiveToolbar className="shrink-0 gap-2 border-b border-line bg-surface-elevated px-3 py-2">
        <span className="w-16 rounded-md border border-line bg-surface px-2 py-1 text-center text-caption text-fg-secondary">
          {selectedRef}
        </span>
        <input
          value={formulaDraft}
          onChange={(e) => setFormulaDraft(e.currentTarget.value)}
          onBlur={() => updateActiveCell(formulaDraft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") updateActiveCell(formulaDraft);
          }}
          placeholder={t("office.xlsx.formulaPlaceholder")}
          className="min-w-48 flex-1 rounded-md border border-line bg-surface px-2 py-1 text-body text-fg outline-none focus:border-brand-400"
        />
        <div className="min-w-0 flex-1" />
        {pendingCount > 0 ? (
          <span className="text-caption text-warning">
            {t("office.xlsx.pendingChanges", { count: pendingCount })}
          </span>
        ) : null}
        <OfficeSaveControls
          path={path}
          dirty={session.dirty}
          saving={session.saving}
          saveError={session.saveError}
          onSave={() => void session.save()}
        />
        <OfficeOpenExternalButton path={path} label={t("office.xlsx.openSystem")} />
      </ResponsiveToolbar>
      {/* 待提交标注底栏绝对定位在表格区底部，不压住工作表标签；按像素排，不随密度缩放。 */}
      <div className={`${DENSITY_FIXED_CLASS} relative min-h-0 flex-1`}>
        {activeSheet ? (
          <XlsxGrid
            key={activeSheet.sheetId}
            sheet={activeSheet}
            selectedRef={selectedRef}
            path={path}
            workspaceRoot={workspaceRoot}
            {...selectionToolbar.gridProps}
            onSelectCell={setSelectedRef}
            onCellChange={(ref, value) => {
              setSelectedRef(ref);
              setModel((prev) =>
                prev ? updateXlsxCell(prev, activeSheet.sheetId, ref, value) : prev,
              );
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-body text-fg-muted">
            {t("office.xlsx.emptyWorkbook")}
          </div>
        )}
        {selectionToolbar.batchBar}
      </div>
      <div className="flex shrink-0 items-center gap-1 border-t border-line bg-surface-elevated px-2 py-1">
        {model.sheets.map((sheet) => (
          <button
            key={sheet.sheetId}
            type="button"
            onClick={() => {
              setActiveSheetId(sheet.sheetId);
              setSelectedRef("A1");
            }}
            className={`rounded-md px-3 py-1 text-caption transition-colors ${
              sheet.sheetId === activeSheet?.sheetId
                ? "bg-brand-100 text-brand-700"
                : "text-fg-secondary hover:bg-surface-hover hover:text-fg"
            }`}
          >
            {sheet.name}
          </button>
        ))}
      </div>
      {selectionToolbar.toolbar}
      {selectionToolbar.menu}
    </div>
  );
}
