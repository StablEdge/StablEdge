import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { XlsxFilterDropdown } from "./XlsxFilterDropdown";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("XlsxFilterDropdown overlay sizing", () => {
  it("uses measured available height and scrolls an oversized option list", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute("role") === "dialog") return new DOMRect(0, 0, 224, 1200);
      return new DOMRect(0, 0, 0, 0);
    });

    render(
      <XlsxFilterDropdown
        values={Array.from({ length: 80 }, (_, index) => `value-${index}`)}
        selected={null}
        anchor={{ x: 400, y: 120 }}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const panel = screen.getByRole("dialog");
    await waitFor(() =>
      expect(panel.style.getPropertyValue("--overlay-available-height")).not.toBe(""),
    );
    expect(panel.style.maxHeight).toBe("var(--overlay-available-height)");
    expect(panel).not.toHaveClass("max-h-80");
    expect(screen.getAllByRole("checkbox")).toHaveLength(80);
    expect(screen.getByText("value-79").parentElement?.parentElement).toHaveClass(
      "overflow-y-auto",
    );
  });
});
