import { create } from "zustand";

type ThreadFlags = Record<string, true>;

function withFlag(flags: ThreadFlags, threadKey: string): ThreadFlags | null {
  return flags[threadKey] ? null : { ...flags, [threadKey]: true };
}

function withoutFlag(flags: ThreadFlags, threadKey: string): ThreadFlags | null {
  if (!flags[threadKey]) return null;
  const { [threadKey]: _removed, ...rest } = flags;
  return rest;
}

type FlagField =
  | "failedByThread"
  | "virtualFileByThread"
  | "imageTimeoutByThread"
  | "imagePendingByThread";

/**
 * 输入框上方的粘贴提示，按对话键记录、只在内存里，不持久化：
 * - `failedByThread`：超长粘贴存附件失败、已退回为直接粘贴；
 * - `virtualFileByThread`：其他应用复制的文件（虚拟文件）没能粘进来，提示改用拖入（0010）；
 * - `imageTimeoutByThread`：粘贴的图片超时没处理完，占位已撤掉，提示重新粘贴；
 * - `imagePendingByThread`：点发送时还有图片没落盘、被拦下；该对话的图片处理结束时自动撤掉。
 */
interface PasteNoticeState {
  failedByThread: ThreadFlags;
  virtualFileByThread: ThreadFlags;
  imageTimeoutByThread: ThreadFlags;
  imagePendingByThread: ThreadFlags;
  report: (threadKey: string) => void;
  dismiss: (threadKey: string) => void;
  reportVirtualFile: (threadKey: string) => void;
  dismissVirtualFile: (threadKey: string) => void;
  reportImageTimeout: (threadKey: string) => void;
  dismissImageTimeout: (threadKey: string) => void;
  reportImagePending: (threadKey: string) => void;
  dismissImagePending: (threadKey: string) => void;
}

export const usePasteNoticeStore = create<PasteNoticeState>()((set) => {
  const toggle = (field: FlagField, on: boolean) => (threadKey: string) =>
    set((state) => {
      const next = (on ? withFlag : withoutFlag)(state[field], threadKey);
      return next ? ({ [field]: next } as Partial<PasteNoticeState>) : {};
    });
  return {
    failedByThread: {},
    virtualFileByThread: {},
    imageTimeoutByThread: {},
    imagePendingByThread: {},
    report: toggle("failedByThread", true),
    dismiss: toggle("failedByThread", false),
    reportVirtualFile: toggle("virtualFileByThread", true),
    dismissVirtualFile: toggle("virtualFileByThread", false),
    reportImageTimeout: toggle("imageTimeoutByThread", true),
    dismissImageTimeout: toggle("imageTimeoutByThread", false),
    reportImagePending: toggle("imagePendingByThread", true),
    dismissImagePending: toggle("imagePendingByThread", false),
  };
});
