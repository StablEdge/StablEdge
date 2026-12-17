/**
 * 岛的渲染态：当前形态（工作区 / 岛）、岛内布局（小球 / 胶囊 / 提示条）、固定、首次设置对话框。
 *
 * 形态的真源是宿主（`window_form::current`），这里是前端镜像：只有宿主命令成功后才写入，
 * `AppShell` 据它决定渲染 `AppLayout` 还是 `IslandShell`。进程启动永远是工作区形态——
 * 宿主不会以岛的几何落盘（见 `window_form::leave_island_before_exit`）。
 */
import { create } from "zustand";
import type { AppForm, HintSide, IslandLayout } from "../../generated/commands";

export type { AppForm, HintSide, IslandLayout };

interface IslandState {
  form: AppForm;
  layout: IslandLayout;
  /** 提示条摆在小球哪一侧；由宿主按工作区算（`WindowFormState.hintSide`）。 */
  hintSide: HintSide;
  /**
   * 胶囊已固定：失焦不自动收起。只在本次进岛内有效——收起小球 / 出岛时解除，
   * 不写偏好（固定是当下手动的一次性状态，不是设置）。
   */
  pinned: boolean;
  /** 首次进岛（或工作目录失效）时的目录选择对话框。 */
  setupOpen: boolean;
  /** 正在与宿主切换形态 / 布局；期间忽略重复点击。 */
  transitioning: boolean;
  setForm: (form: AppForm) => void;
  setLayout: (layout: IslandLayout) => void;
  setHintSide: (side: HintSide) => void;
  setPinned: (pinned: boolean) => void;
  setSetupOpen: (open: boolean) => void;
  setTransitioning: (busy: boolean) => void;
}

export const useIslandStore = create<IslandState>()((set) => ({
  form: "workspace",
  layout: "orb",
  hintSide: "left",
  pinned: false,
  setupOpen: false,
  transitioning: false,
  setForm: (form) => set({ form }),
  setLayout: (layout) => set({ layout }),
  setHintSide: (hintSide) => set({ hintSide }),
  setPinned: (pinned) => set({ pinned }),
  setSetupOpen: (setupOpen) => set({ setupOpen }),
  setTransitioning: (transitioning) => set({ transitioning }),
}));
