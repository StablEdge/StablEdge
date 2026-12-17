/**
 * 应用内点开主题包（`.sdt`）：不进编辑器，排进主题导入队列，由 ThemeHost 弹导入审阅框
 * （与系统双击、拖入窗口同一条路）。
 */
import { useThemeImportStore } from "../store/themeImportStore";

export function openThemePackageForImport(path: string): void {
  useThemeImportStore.getState().enqueue([path]);
}
