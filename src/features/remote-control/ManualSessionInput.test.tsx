import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ManualSessionInput } from "./ManualSessionInput";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function setup(existing: string[] = []) {
  const onAdd = vi.fn();
  render(
    <ManualSessionInput
      kind="lark"
      pattern={/^oc_[0-9a-zA-Z]+$/}
      existing={existing}
      busy={false}
      onAdd={onAdd}
    />,
  );
  const input = screen.getByLabelText("channel.remoteControl.addSession");
  const button = screen.getByRole("button", { name: /channel.remoteControl.addSession/ });
  return { onAdd, input, button };
}

describe("ManualSessionInput", () => {
  it("adds a pasted Lark chat id, trimmed", () => {
    const { onAdd, input, button } = setup();
    fireEvent.change(input, { target: { value: "  oc_cab402dc6447a9323c81  " } });
    fireEvent.click(button);
    expect(onAdd).toHaveBeenCalledWith("oc_cab402dc6447a9323c81");
  });

  it("refuses ids that are not chat ids", () => {
    const { onAdd, input, button } = setup();
    fireEvent.change(input, { target: { value: "ou_user_open_id" } });
    expect(button).toBeDisabled();
    expect(screen.getByText("channel.remoteControl.addSessionInvalid")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("refuses a session that is already approved", () => {
    const { onAdd, input, button } = setup(["oc_abc"]);
    fireEvent.change(input, { target: { value: "oc_abc" } });
    expect(button).toBeDisabled();
    expect(screen.getByText("channel.remoteControl.addSessionDuplicate")).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();
  });
});
