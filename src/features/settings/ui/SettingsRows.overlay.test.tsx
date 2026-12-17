import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SettingsSelectRow } from "./SettingsRows";

describe("SettingsSelectRow overlay", () => {
  it("keeps selection behavior after moving to the shared dropdown shell", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SettingsSelectRow
        title="Theme"
        value="system"
        options={[
          { value: "system", label: "System" },
          { value: "dark", label: "Dark" },
        ]}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: /System/ }));
    const panel = await screen.findByRole("listbox");
    expect(document.body).toContainElement(panel);

    await user.click(screen.getByRole("option", { name: "Dark" }));
    expect(onChange).toHaveBeenCalledWith("dark");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
  });
});
