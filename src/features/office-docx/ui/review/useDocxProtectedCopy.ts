import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import { logger } from "../../../../platform/log";
import { useEditorStore } from "../../../../stores/editorStore";
import { DOCX_REVIEW_NOTICE_TONE, type DocxReviewNotice } from "./useDocxReviewActions";

/** 「复制一份来改」的状态与动作（交给提示条上的按钮）。 */
export interface DocxProtectedCopy {
  copying: boolean;
  make: () => Promise<void>;
}

/**
 * 受保护文档「复制一份来改」：宿主在同目录生成去掉编辑保护的副本（原文件一个字节都不动），
 * 成功后在编辑器里打开副本；失败（如加密文件）时在审阅工具栏提示。副本名后缀取界面语言的文案。
 */
export function useDocxProtectedCopy(
  path: string,
  setNotice: (notice: DocxReviewNotice | null) => void,
): DocxProtectedCopy {
  const { t } = useTranslation("editor");
  const [copying, setCopying] = useState(false);
  const runningRef = useRef(false);
  const make = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setCopying(true);
    try {
      const written = await invokeCmd(CMD.OFFICE_DOCX_UNPROTECTED_COPY, {
        request: { path, suffix: t("office.docx.protection.copySuffix") },
      });
      await useEditorStore.getState().openFile(written.path);
    } catch (error) {
      logger.warn("[office-docx] 生成去掉保护的副本失败", path, error);
      setNotice({
        tone: DOCX_REVIEW_NOTICE_TONE.ERROR,
        text: t("office.docx.protection.copyFailed"),
      });
    } finally {
      runningRef.current = false;
      setCopying(false);
    }
  }, [path, setNotice, t]);
  return useMemo(() => ({ copying, make }), [copying, make]);
}
