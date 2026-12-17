import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { readEditableText, renderTextWithTabs } from "../../ui/docxEditableText";

describe("docxEditableText", () => {
  it("renders tabs as fixed-width non-editable placeholders", () => {
    const view = render(<div>{renderTextWithTabs("甲\tA")}</div>);
    const tab = view.container.querySelector<HTMLElement>("[data-docx-tab]");

    expect(tab).not.toBeNull();
    expect(tab).toHaveAttribute("contenteditable", "false");
    expect(tab).toHaveStyle({ display: "inline-block", width: "48px" });
    expect(view.container.textContent).toBe("甲A");
  });

  it("restores tabs and line breaks while omitting numbering prefixes", () => {
    const root = document.createElement("p");
    root.innerHTML = [
      '<span data-docx-numbering="">1.</span>',
      "正文",
      '<span data-docx-tab=""></span>',
      "<span>tail<br>next</span>",
    ].join("");

    expect(readEditableText(root)).toBe("正文\ttail\nnext");
  });

  it("recurses through nested inline elements", () => {
    const root = document.createElement("p");
    root.innerHTML = "<strong>A<em>B</em></strong>C";

    expect(readEditableText(root)).toBe("ABC");
  });
});
