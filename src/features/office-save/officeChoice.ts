/**
 * Office 通用选择框（0.4.5 Canvas 设默认，A 线）：标题 + 一段说明 + 几个按钮，`askOfficeChoice` 返回用户点的那个。
 * Excel 的保存冲突、外部改动提示、批 1 的「切回旧编辑器」都用它；界面在 `OfficeChoiceDialog.tsx`，
 * Host 挂在 `MainWindowDialogHosts`（保存冲突框之后）。
 *
 * - 同一时刻只问一个：已有一个在问时，后来的请求直接按 `cancelId` 落定，不排队、不覆盖前一个。
 * - 关窗、Esc 都按 `cancelId`；焦点默认落在第一个 `cancel` 色的按钮上。
 */
import { create } from "zustand";

export const OFFICE_CHOICE_TONE = {
  /** 不改变任何东西（取消、保留我的）。 */
  CANCEL: "cancel",
  /** 会丢掉修改（放弃我的、覆盖对方的）。 */
  DANGER: "danger",
  /** 主操作（保存）。 */
  PRIMARY: "primary",
} as const;

export type OfficeChoiceTone = (typeof OFFICE_CHOICE_TONE)[keyof typeof OFFICE_CHOICE_TONE];

export type OfficeChoiceOption<T extends string = string> = {
  id: T;
  label: string;
  tone: OfficeChoiceTone;
};

export type OfficeChoiceRequest<T extends string = string> = {
  title: string;
  message: string;
  /** 按从左到右的顺序排。 */
  options: readonly OfficeChoiceOption<T>[];
  /** 关窗、Esc、已有一个在问时的结果；必须是 options 里的某一个。 */
  cancelId: T;
};

type PendingChoice = {
  request: OfficeChoiceRequest;
  resolve: (id: string) => void;
};

type OfficeChoiceState = {
  pending: PendingChoice | null;
  choose: (id: string) => void;
};

export const useOfficeChoiceStore = create<OfficeChoiceState>()((set, get) => ({
  pending: null,
  choose: (id) => {
    const pending = get().pending;
    set({ pending: null });
    pending?.resolve(id);
  },
}));

export function askOfficeChoice<T extends string>(request: OfficeChoiceRequest<T>): Promise<T> {
  if (useOfficeChoiceStore.getState().pending) return Promise.resolve(request.cancelId);
  return new Promise<T>((resolve) => {
    useOfficeChoiceStore.setState({
      pending: { request, resolve: (id) => resolve(id as T) },
    });
  });
}
