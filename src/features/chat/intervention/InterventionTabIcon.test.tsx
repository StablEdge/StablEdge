import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InterventionTabIcon } from "./InterventionTabIcon";
import { INTERVENTION_KIND } from "./pendingIntervention";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("InterventionTabIcon", () => {
  it("挂旋转的红色角标，并按类型给出悬停说明", () => {
    const { container } = render(
      <InterventionTabIcon intervention={{ kind: INTERVENTION_KIND.QUESTION }} />,
    );
    const icon = screen.getByTestId("conversation-tab-intervention");
    expect(icon).toHaveAttribute("data-kind", INTERVENTION_KIND.QUESTION);
    expect(icon).toHaveAttribute("title", "tabs.intervention.question");
    const badge = container.querySelector(".animate-spin");
    expect(badge).not.toBeNull();
    expect(badge).toHaveClass("text-danger");
  });

  it("工具审批复用工具卡图标（终端为内联 SVG）", () => {
    const { container } = render(
      <InterventionTabIcon
        intervention={{ kind: INTERVENTION_KIND.PERMISSION, toolName: "terminal" }}
      />,
    );
    expect(screen.getByTestId("conversation-tab-intervention")).toHaveAttribute(
      "title",
      "tabs.intervention.permission",
    );
    expect(container.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
  });
});
