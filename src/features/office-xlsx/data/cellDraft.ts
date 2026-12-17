/**
 * 正在编辑的那一格（设计 7.1～7.3，批 2）：格内编辑框和编辑栏共用一份，任一边改了另一边跟着变。
 * null = 就绪（没在编辑）。纯数据小仓库，界面经 useSyncExternalStore 订阅。
 */
import type { EditMode } from "../interaction/editKeys";

export type XlsxCellDraft = {
  /** enter：打字开始（方向键提交并移动）；edit：F2 / 双击 / 编辑栏进入（方向键移光标）。 */
  mode: Exclude<EditMode, "ready">;
  sheetId: string;
  row: number;
  col: number;
  text: string;
  /** 进入编辑时的原值；Esc 后编辑栏回到它。 */
  original: string;
  /** 从哪边进的编辑：编辑栏进入时格内编辑框只显示不抢焦点。 */
  from: "cell" | "bar";
};

export class XlsxCellDraftStore {
  private value: XlsxCellDraft | null = null;
  private readonly listeners = new Set<() => void>();

  get = (): XlsxCellDraft | null => this.value;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(next: XlsxCellDraft | null): void {
    if (next === this.value) return;
    this.value = next;
    for (const listener of this.listeners) listener();
  }

  setText(text: string): void {
    if (this.value && this.value.text !== text) this.set({ ...this.value, text });
  }

  /** 从「输入」切到「编辑」（编辑框里点了一下、按了 F2）：方向键改为移光标。 */
  toEditMode(): void {
    if (this.value?.mode === "enter") this.set({ ...this.value, mode: "edit" });
  }
}
