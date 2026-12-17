import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_PLUGIN_WINDOW_WEB_ANY, WebAnyDeveloperToggle } from "./WebAnyDeveloperToggle";

describe("WebAnyDeveloperToggle", () => {
  const set = vi.fn();

  beforeEach(() => {
    set.mockReset();
    useUiPreferences.setState({ loaded: true, values: {}, set });
  });

  it("is off by default and turns the host switch on", () => {
    render(<WebAnyDeveloperToggle />);
    const toggle = screen.getByRole("switch");
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(set).toHaveBeenCalledWith(PREF_KEY_PLUGIN_WINDOW_WEB_ANY, "true");
  });

  it("reflects a stored enabled value and turns it off", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_PLUGIN_WINDOW_WEB_ANY]: "true" } });
    render(<WebAnyDeveloperToggle />);
    const toggle = screen.getByRole("switch");
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(set).toHaveBeenCalledWith(PREF_KEY_PLUGIN_WINDOW_WEB_ANY, "false");
  });
});
