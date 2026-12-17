import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PreviewConfirmDialog } from "./PreviewConfirmDialog";
import { ACKNOWLEDGEMENT_TONE, type AcknowledgementEntry } from "./previewAcknowledgement";

const BODY = "dialog body";
const CONFIRM = "confirm";
const PLAIN = "plain acknowledgement";
const NOTICE = "notice acknowledgement";
const WARNING = "warning acknowledgement";
const DETAIL = "first detail line";
const SECOND_DETAIL = "second detail line";
const FRAMED_CLASS = "max-h-[55vh]";
const WARNING_FILL_CLASS = "bg-warning/10";

function renderDialog(
  acknowledgement?: AcknowledgementEntry | AcknowledgementEntry[],
  framedBody?: boolean,
) {
  return render(
    <PreviewConfirmDialog
      title="title"
      cancelLabel="cancel"
      confirmLabel={CONFIRM}
      acknowledgement={acknowledgement}
      framedBody={framedBody}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
    >
      <p>{BODY}</p>
    </PreviewConfirmDialog>,
  );
}

function acknowledgementLabel(name: string): HTMLElement {
  const label = screen.getByRole("checkbox", { name }).closest("label");
  if (!label) throw new Error(`no label for ${name}`);
  return label;
}

describe("PreviewConfirmDialog · body frame", () => {
  it("frames the body by default", () => {
    renderDialog();
    expect(screen.getByText(BODY).parentElement).toHaveClass(FRAMED_CLASS, "border", "p-4");
  });

  it("renders the body without the framed box when framedBody is false", () => {
    renderDialog(undefined, false);
    const body = screen.getByText(BODY);
    expect(body).toBeVisible();
    expect(body.parentElement).not.toHaveClass(FRAMED_CLASS);
    expect(document.querySelector(`[class*="${FRAMED_CLASS}"]`)).toBeNull();
    expect(screen.getByRole("button", { name: CONFIRM })).toBeEnabled();
  });
});

describe("PreviewConfirmDialog · acknowledgement tones", () => {
  it("keeps string acknowledgements in the warning style with the triangle icon", () => {
    renderDialog([PLAIN]);
    const label = acknowledgementLabel(PLAIN);
    expect(label).toHaveClass(WARNING_FILL_CLASS, "border-warning/30");
    expect(label.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("checkbox", { name: PLAIN })).not.toHaveAttribute("aria-describedby");
  });

  it("treats an object without tone like a string acknowledgement", () => {
    renderDialog([{ text: WARNING }]);
    const label = acknowledgementLabel(WARNING);
    expect(label).toHaveClass(WARNING_FILL_CLASS);
    expect(label.querySelector("svg")).not.toBeNull();
  });

  it("renders notice acknowledgements with an outline only and no icon", () => {
    renderDialog([{ text: NOTICE, tone: ACKNOWLEDGEMENT_TONE.NOTICE }]);
    const label = acknowledgementLabel(NOTICE);
    expect(label).toHaveClass("border-line");
    expect(label).not.toHaveClass(WARNING_FILL_CLASS);
    expect(label.querySelector("svg")).toBeNull();
  });

  it("shows the detail as a second line without changing the checkbox name", () => {
    renderDialog([{ text: WARNING, detail: DETAIL, tone: ACKNOWLEDGEMENT_TONE.WARNING }]);
    const checkbox = screen.getByRole("checkbox", { name: WARNING });
    expect(checkbox).toHaveAccessibleDescription(DETAIL);
    expect(screen.getByText(DETAIL)).toHaveClass("block");
    expect(acknowledgementLabel(WARNING).querySelector("svg")).not.toBeNull();
  });

  it("shows every line of a multi-line detail", () => {
    renderDialog([{ text: WARNING, detail: [DETAIL, SECOND_DETAIL] }]);
    expect(screen.getByText(DETAIL)).toBeInTheDocument();
    expect(screen.getByText(SECOND_DETAIL)).toBeInTheDocument();
    const checkbox = screen.getByRole("checkbox", { name: WARNING });
    expect(checkbox).toHaveAccessibleDescription(expect.stringContaining(DETAIL));
    expect(checkbox).toHaveAccessibleDescription(expect.stringContaining(SECOND_DETAIL));
  });

  it("still requires every acknowledgement, whatever its tone", () => {
    renderDialog([
      PLAIN,
      { text: NOTICE, detail: DETAIL, tone: ACKNOWLEDGEMENT_TONE.NOTICE },
      { text: WARNING, tone: ACKNOWLEDGEMENT_TONE.WARNING },
    ]);
    const confirm = screen.getByRole("button", { name: CONFIRM });
    fireEvent.click(screen.getByRole("checkbox", { name: PLAIN }));
    fireEvent.click(screen.getByRole("checkbox", { name: NOTICE }));
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: WARNING }));
    expect(confirm).toBeEnabled();
  });
});
