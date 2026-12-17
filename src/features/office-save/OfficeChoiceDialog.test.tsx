/**
 * 通用选择框：askOfficeChoice 弹框、点哪个返回哪个；焦点默认在 cancel 色按钮；已有一个在问时后来的直接按 cancelId 落定。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OfficeChoiceDialogHost } from "./OfficeChoiceDialog";
import {
  OFFICE_CHOICE_TONE,
  askOfficeChoice,
  useOfficeChoiceStore,
  type OfficeChoiceRequest,
} from "./officeChoice";

type Choice = "keep" | "load";

const REQUEST: OfficeChoiceRequest<Choice> = {
  title: "File changed",
  message: "Someone changed it",
  options: [
    { id: "keep", label: "Keep mine", tone: OFFICE_CHOICE_TONE.CANCEL },
    { id: "load", label: "Load new", tone: OFFICE_CHOICE_TONE.DANGER },
  ],
  cancelId: "keep",
};

afterEach(() => {
  useOfficeChoiceStore.setState({ pending: null });
});

describe("OfficeChoiceDialog", () => {
  it("点哪个按钮就返回哪个，选完关框", async () => {
    render(<OfficeChoiceDialogHost />);
    let answer: Promise<Choice> | null = null;
    act(() => {
      answer = askOfficeChoice(REQUEST);
    });
    expect(screen.getByText("Someone changed it")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Keep mine");
    act(() => {
      fireEvent.click(screen.getByText("Load new"));
    });
    await expect(answer).resolves.toBe("load");
    expect(useOfficeChoiceStore.getState().pending).toBeNull();
    expect(screen.queryByText("Someone changed it")).toBeNull();
  });

  it("已有一个在问时，后来的直接按 cancelId 落定，不顶掉前一个", async () => {
    const first = askOfficeChoice(REQUEST);
    await expect(askOfficeChoice({ ...REQUEST, message: "second" })).resolves.toBe("keep");
    expect(useOfficeChoiceStore.getState().pending?.request.message).toBe("Someone changed it");
    act(() => useOfficeChoiceStore.getState().choose("load"));
    await expect(first).resolves.toBe("load");
  });
});
