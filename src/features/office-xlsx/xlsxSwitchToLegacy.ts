/**
 * 把一个 xlsx 标签切回旧编辑器（差距表第 6 项）。按路径打开的 Canvas 标签没有 data URL，
 * 直接换旧编辑器会报 noBinary，所以先按标签记下「已切回」（之后这个标签不再按路径加载），
 * 再强制从磁盘重读一次拿 data URL；重读期间入口显示加载中。
 * Canvas 里未保存的修改由调用方先处理（有修改时不让切，或先问用户），这里不管。
 */
import { logger } from "../../platform/log";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, type EditorTab } from "../../stores/editorTabs";
import {
  clearXlsxLegacyTab,
  isXlsxLegacyTab,
  setXlsxLegacyTab,
  xlsxLegacyTabPaths,
} from "./xlsxLegacyTabs";

function hasFileTab(tabs: readonly EditorTab[], path: string): boolean {
  return tabs.some((tab) => isFileTab(tab) && tab.path === path);
}

let watchingTabs = false;

/** 标签关掉就清掉记录，再打开同一文件回到默认入口。只挂一次，跟应用同寿命。 */
function watchClosedTabs(): void {
  if (watchingTabs) return;
  watchingTabs = true;
  useEditorStore.subscribe((state) => {
    for (const path of xlsxLegacyTabPaths()) {
      if (!hasFileTab(state.tabs, path)) clearXlsxLegacyTab(path);
    }
  });
}

export async function switchXlsxTabToLegacy(path: string): Promise<void> {
  watchClosedTabs();
  const store = useEditorStore.getState();
  const tab = store.tabs.find((t) => isFileTab(t) && t.path === path);
  // 开关关着时标签本来就读了 data URL，直接切；按路径打开的标签要先重读
  if (!tab || !isFileTab(tab) || tab.dataUrl) {
    setXlsxLegacyTab(path, "ready");
    return;
  }
  setXlsxLegacyTab(path, "loading");
  try {
    await store.reloadFromDisk(path);
  } catch (err) {
    // 读不到就照样交给旧编辑器，由它显示「没读到内容」，不卡在加载中
    logger.error(`切回旧编辑器时重读失败 (${path}): ${String(err)}`);
  } finally {
    // 重读期间标签被关掉的话记录已清，不再写回
    if (isXlsxLegacyTab(path)) setXlsxLegacyTab(path, "ready");
  }
}
