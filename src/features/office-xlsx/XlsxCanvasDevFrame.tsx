import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { extOf } from "../../components/editor/fileKind";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab } from "../../stores/editorTabs";
import { XLSX_EXT } from "./constants";
import {
  setXlsxCanvasEnabled,
  showXlsxCanvasDevToggle,
  useXlsxCanvasEnabled,
} from "./xlsxCanvasDevSwitch";
import { clearXlsxLegacyTab } from "./xlsxLegacyTabs";

/**
 * 开发构建里给 xlsx 标签右下角加一个「新编辑器（开发）」开关；正式包和单测里原样返回子节点。
 * 切换后把已打开的 xlsx 标签都从磁盘重读一遍：开着时按路径只 stat，关着时旧编辑器要重新取 data URL。
 * 各标签「已切回旧编辑器」的记录一并清掉，按新开关重新选入口。
 */
export function XlsxCanvasDevFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation("editor");
  const enabled = useXlsxCanvasEnabled();
  if (!showXlsxCanvasDevToggle()) return <>{children}</>;
  const toggle = () => {
    setXlsxCanvasEnabled(!enabled);
    const store = useEditorStore.getState();
    for (const tab of store.tabs) {
      if (isFileTab(tab) && !tab.pluginEditor && extOf(tab.path) === XLSX_EXT) {
        clearXlsxLegacyTab(tab.path);
        void store.reloadFromDisk(tab.path);
      }
    }
  };
  return (
    <div className="relative h-full min-h-0">
      {children}
      <button
        type="button"
        aria-pressed={enabled}
        title={t("office.xlsxCanvas.devSwitchHint")}
        onClick={toggle}
        className={`absolute bottom-10 right-5 z-20 rounded-full border px-2.5 py-1 text-caption shadow-sm opacity-80 hover:opacity-100 ${
          enabled
            ? "border-brand-500 bg-brand-100 text-brand-700"
            : "border-line bg-surface-elevated text-fg-secondary"
        }`}
      >
        {t("office.xlsxCanvas.devSwitch")} · {enabled ? "ON" : "OFF"}
      </button>
    </div>
  );
}
