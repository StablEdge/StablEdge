import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InlineAlert } from "./InlineAlert";

describe("InlineAlert", () => {
  it.each([
    ["info", "border-info-border", "bg-info-soft", "text-info"],
    ["infoSoft", "border-transparent", "bg-info-soft", "text-fg"],
    ["success", "border-success-border", "bg-success-soft", "text-success"],
    ["warning", "border-warning-border", "bg-warning-soft", "text-warning"],
    ["danger", "border-danger-border", "bg-danger-soft", "text-danger"],
  ] as const)("renders the %s tone with semantic tokens", (tone, border, background, text) => {
    render(
      <InlineAlert tone={tone} role="alert">
        Message
      </InlineAlert>,
    );

    expect(screen.getByRole("alert")).toHaveClass(border, background, text);
  });

  it("renders optional icon and actions while preserving custom classes", () => {
    render(
      <InlineAlert
        tone="info"
        icon={<span data-testid="icon">i</span>}
        actions={<button type="button">Retry</button>}
        className="break-all"
      >
        Message
      </InlineAlert>,
    );

    expect(screen.getByTestId("icon")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.getByText("Message").parentElement).toHaveClass("break-all");
  });
});
