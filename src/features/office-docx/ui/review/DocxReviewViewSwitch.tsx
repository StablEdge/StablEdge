import { useTranslation } from "react-i18next";

import { SegmentedChoice } from "../../../../shared/ui/SegmentedChoice";
import { DOCX_REVIEW_VIEW, DOCX_REVIEW_VIEW_ORDER, type DocxReviewView } from "../../constants";

const VIEW_LABEL_KEY: Record<DocxReviewView, string> = {
  [DOCX_REVIEW_VIEW.MARKUP]: "office.docx.review.viewMarkup",
  [DOCX_REVIEW_VIEW.FINAL]: "office.docx.review.viewFinal",
  [DOCX_REVIEW_VIEW.ORIGINAL]: "office.docx.review.viewOriginal",
};

interface DocxReviewViewSwitchProps {
  value: DocxReviewView;
  onChange: (view: DocxReviewView) => void;
}

/** docx 工具栏里的修订视图切换：带标记 / 最终版 / 原始版。 */
export function DocxReviewViewSwitch({ value, onChange }: DocxReviewViewSwitchProps) {
  const { t } = useTranslation("editor");
  return (
    <SegmentedChoice
      compact
      value={value}
      onChange={onChange}
      ariaLabel={t("office.docx.review.viewLabel")}
      options={DOCX_REVIEW_VIEW_ORDER.map((view) => ({
        value: view,
        label: t(VIEW_LABEL_KEY[view]),
      }))}
    />
  );
}
