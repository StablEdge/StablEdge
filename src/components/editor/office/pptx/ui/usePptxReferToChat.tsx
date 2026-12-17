/**
 * PPT 右键「引用到对话」：把引用插进当前对话的输入框，插不进时退回复制到剪贴板；
 * 结果提示挂在画布右下角，换文件就清掉。插入与提示的逻辑在 office 共用模块
 * （features/office-editor/shared/chat-reference），这里只接 PPT 的调用和提示位置。
 */
import type { ReactNode } from "react";

import type { OfficeReference } from "../../../../../entities/chat";
import {
  referToChat,
  useOfficeReferenceNotice,
} from "../../../../../features/office-editor/shared/chat-reference/officeChatReference";
import { OfficeReferenceNotice } from "../../../../../features/office-editor/shared/chat-reference/OfficeReferenceNotice";

export interface PptxReferToChat {
  /** `copyFallback` 把同一份引用复制到剪贴板（借 copy 事件），成功返回 true。 */
  refer: (ref: OfficeReference | null, copyFallback: () => boolean) => void;
  /** 画布右下角的结果提示（已插进输入框 / 已复制）；没有结果时为 null。 */
  notice: ReactNode;
}

export function usePptxReferToChat(path: string): PptxReferToChat {
  const { result, show } = useOfficeReferenceNotice(path);
  return {
    refer: (ref, copyFallback) => show(referToChat(ref, copyFallback)),
    notice: result ? (
      <div className="pointer-events-none absolute bottom-3 right-3 rounded-md border border-line bg-surface px-2 py-0.5">
        <OfficeReferenceNotice result={result} />
      </div>
    ) : null,
  };
}
