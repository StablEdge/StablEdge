import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Info } from "../../shared/ui/icons";
import { describe, expect, it } from "vitest";
import { FieldHint } from "./FieldHint";

describe("FieldHint", () => {
  it("悬停时显示说明，移开后收起", async () => {
    render(<FieldHint text="只是本机用来区分多个机器人的名字" />);
    const icon = screen.getByRole("button", { name: "只是本机用来区分多个机器人的名字" });
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.pointerEnter(icon);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "只是本机用来区分多个机器人的名字",
    );

    fireEvent.pointerLeave(icon);
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });

  it("点击不会把已显示的说明收起", async () => {
    render(<FieldHint text="说明" />);
    const icon = screen.getByRole("button", { name: "说明" });
    fireEvent.pointerEnter(icon);
    fireEvent.click(icon);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("说明");
  });

  it("传了 icon 时画传入的图标，不传时仍是默认图标", () => {
    const { unmount } = render(<FieldHint text="默认" />);
    const fallback = screen.getByRole("button", { name: "默认" }).querySelector("svg");
    expect(fallback?.getAttribute("class")).toContain("lucide-circle-alert");
    unmount();
    render(<FieldHint text="自定义" icon={Info} />);
    const custom = screen.getByRole("button", { name: "自定义" }).querySelector("svg");
    expect(custom?.getAttribute("class")).toContain("lucide-info");
    expect(custom?.getAttribute("class")).not.toContain("lucide-circle-alert");
  });
});
