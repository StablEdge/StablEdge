import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DOCX_REVIEW_VIEW } from "../../constants";
import { DocxReviewViewSwitch } from "../../ui/review/DocxReviewViewSwitch";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

describe("DocxReviewViewSwitch", () => {
  it("lists the three views in order and marks the current one", () => {
    render(<DocxReviewViewSwitch value={DOCX_REVIEW_VIEW.FINAL} onChange={() => {}} />);
    const group = screen.getByRole("radiogroup", { name: "office.docx.review.viewLabel" });
    const options = screen.getAllByRole("radio");

    expect(group).toBeInTheDocument();
    expect(options.map((option) => option.textContent)).toEqual([
      "office.docx.review.viewMarkup",
      "office.docx.review.viewFinal",
      "office.docx.review.viewOriginal",
    ]);
    expect(options[1]).toHaveAttribute("aria-checked", "true");
  });

  it("reports the chosen view", () => {
    const onChange = vi.fn();
    render(<DocxReviewViewSwitch value={DOCX_REVIEW_VIEW.MARKUP} onChange={onChange} />);

    fireEvent.click(screen.getByRole("radio", { name: "office.docx.review.viewOriginal" }));

    expect(onChange).toHaveBeenCalledWith(DOCX_REVIEW_VIEW.ORIGINAL);
  });
});
