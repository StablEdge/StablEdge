import { create } from "zustand";

interface MacPermissionsWizardState {
  /** 设置页「打开授权向导」手动打开（不受「本版本已弹过」限制）。 */
  manualOpen: boolean;
  openWizard: () => void;
  closeWizard: () => void;
}

/** macOS 全量授权向导的手动开关；自动弹出由 `MacPermissionsModal` 内的 gate 决定。 */
export const useMacPermissionsWizard = create<MacPermissionsWizardState>()((set) => ({
  manualOpen: false,
  openWizard: () => set({ manualOpen: true }),
  closeWizard: () => set({ manualOpen: false }),
}));
