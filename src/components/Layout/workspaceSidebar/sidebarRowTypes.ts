/**
 * 抽屉里对话行的共用交互 props。
 *
 * 叶子模块：`SidebarThreadList`（原名转出）与它渲染的 `MasterThreadRow`、`ForkGroupRow` 等行组件都用它，
 * 放在这里断开列表 ↔ 行组件之间的模块循环。
 */

/** 抽屉 / 子抽屉共用的对话行交互。 */
export interface SidebarThreadRowProps {
  activeThreadId: string | null;
  onSwitch: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string, isPinned: boolean) => void;
}
