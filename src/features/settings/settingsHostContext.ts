import { createContext, useContext } from "react";

/**
 * 设置页向宿主布局要的能力。面板组件（`SETTINGS_PAGE_PANELS`）不带 props，需要离开设置页的
 * 操作（如「打开项目」后回到对话页）从这里取；单测里不提供时是空操作。
 */
export interface SettingsHost {
  /** 切回对话页。 */
  showChat: () => void;
}

const NOOP_HOST: SettingsHost = { showChat: () => {} };

export const SettingsHostContext = createContext<SettingsHost>(NOOP_HOST);

export function useSettingsHost(): SettingsHost {
  return useContext(SettingsHostContext);
}
