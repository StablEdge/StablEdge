import { create } from "zustand";

/**
 * 「把这个文件装成能力」的跨页请求。
 *
 * 产物卡片（聊天里的、产物面板里的）需要让用户安装 Agent 刚打好的插件包，但安装本身
 * 必须留在能力页那套权限审阅弹窗里——聊天侧不能自己把插件装上去，否则就绕过了"安装
 * 由用户确认"这条线。所以这里只投递"要装哪个文件"：`AppLayout` 看见请求就切到能力页，
 * 能力页挂上后自己取走并跑既有的文件判定链路（见
 * `features/skills/abilityInstallRoute.ts`）。
 *
 * 切页时不清请求：发起时能力页往往还没挂载，清早了请求就丢了。只有真正接手安装的那一
 * 侧才有资格清。
 */
interface AbilityInstallRequestState {
  /** 待安装文件的绝对路径；`null` 表示没有在途请求。 */
  path: string | null;
  requestInstall: (path: string) => void;
  clearRequest: () => void;
}

export const useAbilityInstallRequestStore = create<AbilityInstallRequestState>((set) => ({
  path: null,
  requestInstall: (path) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    set({ path: trimmed });
  },
  clearRequest: () => set({ path: null }),
}));

/** 请求把某个文件装成能力（是技能还是插件由文件自己说明，调用方不必先判定）。 */
export function requestAbilityInstall(path: string): void {
  useAbilityInstallRequestStore.getState().requestInstall(path);
}
