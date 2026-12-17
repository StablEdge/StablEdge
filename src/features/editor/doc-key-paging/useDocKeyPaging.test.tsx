import { useRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_STEP, type PageStep } from "./constants";
import { useDocKeyPaging } from "./useDocKeyPaging";

interface HarnessProps {
  onStep: (step: PageStep) => void;
  enabled?: boolean;
}

function Harness({ onStep, enabled = true }: HarnessProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  useDocKeyPaging({ containerRef: ref, enabled, onStep });
  return (
    <>
      <textarea data-testid="composer" />
      <div ref={ref} data-testid="doc" tabIndex={0}>
        <button type="button" data-testid="thumb">
          1
        </button>
        <input data-testid="field" />
        <select data-testid="font">
          <option>a</option>
        </select>
        <div data-testid="text" tabIndex={0} contentEditable suppressContentEditableWarning>
          hello
        </div>
      </div>
    </>
  );
}

function setup(enabled = true) {
  const onStep = vi.fn();
  render(<Harness onStep={onStep} enabled={enabled} />);
  return onStep;
}

function blurAll() {
  (document.activeElement as HTMLElement | null)?.blur();
}

afterEach(() => blurAll());

describe("useDocKeyPaging — focus inside the preview", () => {
  it("pages with arrows, PageUp/Down, Home/End and Space, and prevents the default", () => {
    const onStep = setup();
    const doc = screen.getByTestId("doc");
    doc.focus();
    const pressed = [
      ["ArrowRight", PAGE_STEP.NEXT],
      ["ArrowLeft", PAGE_STEP.PREV],
      ["ArrowDown", PAGE_STEP.NEXT],
      ["ArrowUp", PAGE_STEP.PREV],
      ["PageDown", PAGE_STEP.NEXT],
      ["PageUp", PAGE_STEP.PREV],
      ["Home", PAGE_STEP.FIRST],
      ["End", PAGE_STEP.LAST],
      [" ", PAGE_STEP.NEXT],
    ] as const;
    for (const [key, step] of pressed) {
      onStep.mockClear();
      const notCancelled = fireEvent.keyDown(doc, { key });
      expect(onStep).toHaveBeenCalledWith(step);
      expect(notCancelled).toBe(false);
    }
    onStep.mockClear();
    fireEvent.keyDown(doc, { key: " ", shiftKey: true });
    expect(onStep).toHaveBeenCalledWith(PAGE_STEP.PREV);
  });

  it("does not intercept while editing text, in inputs or in a select", () => {
    const onStep = setup();
    for (const id of ["text", "field", "font"]) {
      const el = screen.getByTestId(id);
      el.focus();
      expect(fireEvent.keyDown(el, { key: "ArrowRight" })).toBe(true);
      fireEvent.keyDown(el, { key: " " });
    }
    expect(onStep).not.toHaveBeenCalled();
  });

  it("pages with arrows on a thumbnail button but leaves Space to click it", () => {
    const onStep = setup();
    const thumb = screen.getByTestId("thumb");
    thumb.focus();
    fireEvent.keyDown(thumb, { key: " " });
    expect(onStep).not.toHaveBeenCalled();
    fireEvent.keyDown(thumb, { key: "ArrowDown" });
    expect(onStep).toHaveBeenCalledWith(PAGE_STEP.NEXT);
  });

  it("skips modifier combos, IME composition and keys already handled", () => {
    const onStep = setup();
    const doc = screen.getByTestId("doc");
    doc.focus();
    fireEvent.keyDown(doc, { key: "ArrowRight", ctrlKey: true });
    fireEvent.keyDown(doc, { key: "ArrowRight", keyCode: 229 });
    fireEvent.keyDown(doc, { key: "ArrowRight", isComposing: true });
    const swallow = (e: Event) => e.preventDefault();
    doc.addEventListener("keydown", swallow);
    fireEvent.keyDown(doc, { key: "ArrowRight" });
    doc.removeEventListener("keydown", swallow);
    expect(onStep).not.toHaveBeenCalled();
  });

  it("does nothing when disabled", () => {
    const onStep = setup(false);
    const doc = screen.getByTestId("doc");
    doc.focus();
    fireEvent.keyDown(doc, { key: "ArrowRight" });
    expect(onStep).not.toHaveBeenCalled();
  });
});

describe("useDocKeyPaging — hover", () => {
  it("pages while hovered when no control holds focus", () => {
    const onStep = setup();
    blurAll();
    fireEvent.mouseEnter(screen.getByTestId("doc"));
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onStep).toHaveBeenCalledWith(PAGE_STEP.NEXT);
  });

  it("never steals keys from a focused control outside, even while hovered", () => {
    const onStep = setup();
    const composer = screen.getByTestId("composer");
    composer.focus();
    fireEvent.mouseEnter(screen.getByTestId("doc"));
    expect(fireEvent.keyDown(composer, { key: "ArrowRight" })).toBe(true);
    fireEvent.keyDown(composer, { key: " " });
    expect(onStep).not.toHaveBeenCalled();
  });

  it("stops after the pointer leaves, and without hover nothing happens", () => {
    const onStep = setup();
    blurAll();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    const doc = screen.getByTestId("doc");
    fireEvent.mouseEnter(doc);
    fireEvent.mouseLeave(doc);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onStep).not.toHaveBeenCalled();
  });

  it("does not page through a modal that covers the preview", () => {
    const onStep = setup();
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    blurAll();
    fireEvent.mouseEnter(screen.getByTestId("doc"));
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    modal.remove();
    expect(onStep).not.toHaveBeenCalled();
  });
});
