/**
 * 主题尺寸参数里要进 JS 计算的两项：展开侧栏宽度、对话区宽度档位（方案 2.8）。
 *
 * 只在主题生效期间覆盖，不写进用户偏好：
 * - 侧栏宽度：主题给了就用主题的，否则用默认 280px（侧栏宽度没有用户设置项）。
 * - 对话区宽度：用户自己选过档位（不是默认「自动」）时以用户为准，否则用主题给的档位。
 */
import { SIDEBAR_EXPANDED_WIDTH } from "../../chat-workspace/chatPaneLayout";
import {
  DEFAULT_CHAT_COLUMN_WIDTH,
  type ChatColumnWidthMode,
} from "../../../shared/theme/chatLayout";
import { useUserThemeStore } from "./userThemeStore";

export function useThemeSidebarWidth(): number {
  return useUserThemeStore((s) => s.runtime.layout.sidebarWidth) ?? SIDEBAR_EXPANDED_WIDTH;
}

/** 用户档位与主题档位合成后的生效档位。 */
export function resolveEffectiveChatColumnMode(
  userMode: ChatColumnWidthMode,
  themeMode: ChatColumnWidthMode | null,
): ChatColumnWidthMode {
  return userMode === DEFAULT_CHAT_COLUMN_WIDTH && themeMode ? themeMode : userMode;
}

export function useEffectiveChatColumnMode(userMode: ChatColumnWidthMode): ChatColumnWidthMode {
  const themeMode = useUserThemeStore((s) => s.runtime.layout.chatColumn);
  return resolveEffectiveChatColumnMode(userMode, themeMode);
}
