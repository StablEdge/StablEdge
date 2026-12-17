import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfPreview } from "./PdfPreview";

const PDF_DATA_URL = "data:application/pdf;base64,JVBERi0=";

function Page() {
  return (
    <>
      <textarea data-testid="composer" />
      <button type="button" data-testid="tree-item">
        report.pdf
      </button>
      <PdfPreview dataUrl={PDF_DATA_URL} name="report.pdf" />
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:pdf"), revokeObjectURL: vi.fn() });
});

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** jsdom 的 window.focus 只报「未实现」，换成空实现免得刷屏。 */
async function findFrame(): Promise<HTMLIFrameElement> {
  const frame = (await screen.findByTestId("editor-pdf-preview")) as HTMLIFrameElement;
  if (frame.contentWindow) vi.spyOn(frame.contentWindow, "focus").mockImplementation(() => {});
  return frame;
}

describe("PdfPreview keyboard focus handoff", () => {
  it("gives the reader focus on open so arrow keys page right away", async () => {
    render(<Page />);
    const frame = await findFrame();
    screen.getByTestId("tree-item").focus();
    fireEvent.load(frame);
    expect(document.activeElement).toBe(frame);
  });

  it("does not steal focus from the chat composer while the user is typing", async () => {
    render(<Page />);
    const frame = await findFrame();
    const composer = screen.getByTestId("composer");
    composer.focus();
    fireEvent.load(frame);
    expect(document.activeElement).toBe(composer);
  });

  it("takes focus on hover only when no control holds focus", async () => {
    render(<Page />);
    const frame = await findFrame();
    // 用输入框而不是按钮：jsdom 可能自己补发 iframe load，按钮持焦时会被「打开即交焦点」接走。
    // 按钮挡住悬停的规则见 focusHandoff.test。
    const composer = screen.getByTestId("composer");
    composer.focus();
    fireEvent.mouseEnter(frame);
    expect(document.activeElement).toBe(composer);

    composer.blur();
    fireEvent.mouseEnter(frame);
    expect(document.activeElement).toBe(frame);
  });
});
