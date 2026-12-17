import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfPreview } from "./PdfPreview";

describe("PdfPreview", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders the PDF through a revocable blob URL", async () => {
    const createObjectURL = vi.fn(() => "blob:editor-pdf");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    const { unmount } = render(
      <PdfPreview dataUrl="data:application/pdf;base64,JVBERi0=" name="report.pdf" />,
    );
    const frame = await screen.findByTestId("editor-pdf-preview");
    expect(frame).toHaveAttribute("src", "blob:editor-pdf");
    expect(createObjectURL).toHaveBeenCalledOnce();

    unmount();
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:editor-pdf"));
  });
});
