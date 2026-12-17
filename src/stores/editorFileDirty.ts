import { useEditorStore } from "./editorStore";
import { isFileTab } from "./editorTabs";

/**
 * 由自管编辑态的标签体（PPTX / DOCX 画布）回写未保存标记。
 *
 * 磁盘重载会跳过 dirty 标签；不回写的话，agent 改盘后的自动重载会冲掉用户尚未
 * 提交的画布修改。
 */
export function markFileTabDirty(path: string, dirty: boolean): void {
  useEditorStore.setState((state) => {
    const current = state.tabs.find((tab) => isFileTab(tab) && tab.path === path);
    if (!current || !isFileTab(current) || current.dirty === dirty) return {};
    return {
      tabs: state.tabs.map((tab) =>
        isFileTab(tab) && tab.path === path ? { ...tab, dirty } : tab,
      ),
    };
  });
}
