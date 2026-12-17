/**
 * 对话区「自定义」宽度的写入动作。字段（`chatColumnWidth` / `chatColumnCustomWidthPx`）仍在
 * themeStore 里、随 `theme-storage` 持久化；动作单独放这里，themeStore 只管字段与迁移。
 *
 * 对话区两侧拖动手柄（松手时）与设置 › 通用 › 对话 ›「自定义宽度」调同一组函数。
 */
import {
  customChatColumnWidthState,
  DEFAULT_CHAT_COLUMN_WIDTH_STATE,
} from "../shared/theme/chatLayout";
import { useThemeStore } from "./themeStore";

/** 切到「自定义」并保存列宽（夹到上下限）。拖动手柄只在松手时调一次。 */
export function setChatColumnCustomWidth(px: number): void {
  useThemeStore.setState(customChatColumnWidthState(px));
}

/** 对话区宽度恢复默认（自动档 + 默认像素）：双击手柄、设置页「恢复默认」。 */
export function resetChatColumnWidth(): void {
  useThemeStore.setState(DEFAULT_CHAT_COLUMN_WIDTH_STATE);
}
