/** 密码框「显示 / 隐藏」：默认隐藏，点眼睛切换类型和按钮名，值不变。 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SecretInput } from "./SecretInput";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("SecretInput", () => {
  it("默认是密码框，点一下显示，再点一下隐藏", () => {
    render(<SecretInput aria-label="token" value="s3cret" onChange={() => {}} />);
    const field = screen.getByLabelText("token");
    expect(field).toHaveAttribute("type", "password");

    fireEvent.click(screen.getByRole("button", { name: "secretInput.show" }));
    expect(field).toHaveAttribute("type", "text");
    expect(field).toHaveValue("s3cret");

    fireEvent.click(screen.getByRole("button", { name: "secretInput.hide" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("className 作用在输入框上，禁用时切换按钮也禁用", () => {
    render(<SecretInput aria-label="token" className="h-8" disabled defaultValue="" />);
    expect(screen.getByLabelText("token")).toHaveClass("h-8", "pr-8");
    expect(screen.getByRole("button", { name: "secretInput.show" })).toBeDisabled();
  });
});
