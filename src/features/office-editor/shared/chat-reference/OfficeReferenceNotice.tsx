import { useTranslation } from "react-i18next";

import { OFFICE_REFERENCE_RESULT_KEY, type OfficeReferenceResult } from "./officeChatReference";

export const OFFICE_REFERENCE_NOTICE_TEST_ID = "office-reference-notice";

interface OfficeReferenceNoticeProps {
  result: OfficeReferenceResult;
  /** 外层定位（PPT 画布角落 / Word 工具条提示位）。 */
  className?: string;
}

/** 「引用到对话」的结果提示：已引用到输入框，或已复制、可到输入框粘贴。 */
export function OfficeReferenceNotice({ result, className = "" }: OfficeReferenceNoticeProps) {
  const { t } = useTranslation("editor");
  const text = t(OFFICE_REFERENCE_RESULT_KEY[result]);
  return (
    <span
      role="status"
      data-testid={OFFICE_REFERENCE_NOTICE_TEST_ID}
      data-result={result}
      className={`inline-flex min-w-0 max-w-96 items-center text-micro text-fg-muted ${className}`}
    >
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
    </span>
  );
}
