/**
 * Word / PPT 右键「引用到对话」：能插就把引用 chip 直接插进当前对话的输入框；没有可写的输入框
 * （或这次选区生成不了引用）时退回复制到剪贴板，提示用户到输入框粘贴。
 * 插入走 platform 入口，编辑器不直接依赖聊天组件或 chatStore。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { OfficeReference } from "../../../../entities/chat";
import { insertReferenceIntoComposer } from "../../../../platform/composerReferenceInsert";

export const OFFICE_REFERENCE_RESULT = {
  /** 已插进输入框。 */
  REFERENCED: "referenced",
  /** 没有可写的输入框，已复制到剪贴板。 */
  COPIED: "copied",
} as const;

export type OfficeReferenceResult =
  (typeof OFFICE_REFERENCE_RESULT)[keyof typeof OFFICE_REFERENCE_RESULT];

/** 菜单项文案键（editor 命名空间）：Word 跨段菜单与 PPT 四种菜单共用。 */
export const OFFICE_REFERENCE_TO_CHAT_KEY = "office.reference.toChat";

/** 结果提示文案键（editor 命名空间）；「已引用到输入框」沿用标注发送条的现成文案。 */
export const OFFICE_REFERENCE_RESULT_KEY: Record<OfficeReferenceResult, string> = {
  [OFFICE_REFERENCE_RESULT.REFERENCED]: "annotations.send.feedback.referenced",
  [OFFICE_REFERENCE_RESULT.COPIED]: "office.reference.copiedFallback",
};

/** 结果提示停留时长：只是确认动作已生效，不需要用户去关。 */
export const OFFICE_REFERENCE_NOTICE_MS = 2500;

/**
 * 引用到对话。`copyFallback` 把同一份引用写进剪贴板（借 copy 事件，带自定义 MIME），成功返回 true。
 * 两条路都没走通时返回 null（不提示）。
 */
export function referToChat(
  ref: OfficeReference | null,
  copyFallback: () => boolean,
): OfficeReferenceResult | null {
  if (ref && insertReferenceIntoComposer({ kind: "officeRef", ref })) {
    return OFFICE_REFERENCE_RESULT.REFERENCED;
  }
  return copyFallback() ? OFFICE_REFERENCE_RESULT.COPIED : null;
}

export interface OfficeReferenceNoticeState {
  result: OfficeReferenceResult | null;
  show: (result: OfficeReferenceResult | null) => void;
}

/** 结果提示：显示一会儿自动消失；`resetKey`（文件路径）一变就清掉。 */
export function useOfficeReferenceNotice(resetKey: string): OfficeReferenceNoticeState {
  const [result, setResult] = useState<OfficeReferenceResult | null>(null);
  const timerRef = useRef<number | null>(null);
  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  const show = useCallback(
    (next: OfficeReferenceResult | null) => {
      clearTimer();
      setResult(next);
      if (next === null) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setResult(null);
      }, OFFICE_REFERENCE_NOTICE_MS);
    },
    [clearTimer],
  );
  useEffect(() => {
    setResult(null);
    clearTimer();
  }, [clearTimer, resetKey]);
  useEffect(() => clearTimer, [clearTimer]);
  return { result, show };
}
