import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WebDomainBar } from "./WebDomainBar";

describe("WebDomainBar", () => {
  it("highlights the registrable domain of the current host", () => {
    render(<WebDomainBar pluginName="Docs" host="docs.example.co.uk" />);
    expect(
      screen.getByRole("status", { name: "plugins.window.web.domainBar.label" }),
    ).toBeVisible();
    expect(screen.getByTestId("web-domain-registrable")).toHaveTextContent("example.co.uk");
    expect(screen.getByTestId("web-domain-host")).toHaveTextContent("docs.example.co.uk");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a blocked notice with the blocked registrable domain", () => {
    render(
      <WebDomainBar pluginName="Docs" host="docs.example.com" blockedHost="ads.tracker.net" />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("plugins.window.web.domainBar.blocked");
  });
});
