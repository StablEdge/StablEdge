import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VariableRefPopupBase } from "./VariableRefPopupBase";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("VariableRefPopupBase overlay", () => {
  it("使用虚拟锚点 portal，并保留 pointerdown 选择行为", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <div data-testid="host">
        <VariableRefPopupBase
          anchorRect={{ top: 80, left: 120 }}
          options={[
            {
              nodeId: "source",
              nodeLabel: "Source",
              portId: "text",
              portLabel: "Text",
              dataType: "text",
              ref: "{{source.text}}",
            },
          ]}
          filter=""
          activeIdx={0}
          onSelect={onSelect}
          onClose={onClose}
        />
      </div>,
    );

    const popup = screen.getByRole("listbox");
    expect(screen.getByTestId("host")).not.toContainElement(popup);
    expect(popup.style.position).toBe("fixed");

    fireEvent.pointerDown(screen.getByRole("button", { name: /Source/ }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ ref: "{{source.text}}" }));

    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalled();
  });
});
