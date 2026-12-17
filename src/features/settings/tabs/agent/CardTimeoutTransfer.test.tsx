import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { CardTimeoutTransfer } from "./CardTimeoutTransfer";

beforeAll(async () => {
  await initI18n("zh-CN");
});

type Props = ComponentProps<typeof CardTimeoutTransfer>;

/** 12-01 起秒数和逐类一直等在同一行：秒数区间与提交回调给默认值，各用例只覆盖关心的。 */
function renderRow(props: Partial<Props> & Pick<Props, "untimed">) {
  return render(
    <CardTimeoutTransfer
      timeoutSeconds={120}
      min={60}
      max={360}
      onChange={vi.fn()}
      onTimeoutCommit={vi.fn()}
      {...props}
    />,
  );
}

async function openModal(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "按类别…" }));
  return screen.getByRole("dialog");
}

describe("CardTimeoutTransfer（V9：确认卡等待时长）", () => {
  it("一行里是秒数和「按类别…」，点开才是居中弹窗", async () => {
    const user = userEvent.setup();
    renderRow({ untimed: ["memory", "shell"] });

    expect(screen.getByRole("spinbutton", { name: "等待秒数" })).toHaveValue(120);
    expect(screen.getByTestId("card-timeout-summary")).toHaveTextContent("60–360 秒；2 类一直等。");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const dialog = await openModal(user);
    expect(within(dialog).getByText(/120 秒后自动取消/)).toBeInTheDocument();
    // 每类一行。
    expect(within(dialog).getAllByRole("switch")).toHaveLength(9);
    // 弹窗底部说明不再提「与卡片底部开关同步」。
    expect(within(dialog).queryByText(/同步/)).not.toBeInTheDocument();
  });

  it("没有一直等的类别时，说明写区间和可按类别设为一直等", () => {
    renderRow({ untimed: [] });
    expect(screen.getByTestId("card-timeout-summary")).toHaveTextContent(
      "60–360 秒；可按类别设为一直等。",
    );
  });

  it("秒数失焦提交，并夹取到合法区间", async () => {
    const user = userEvent.setup();
    const onTimeoutCommit = vi.fn();
    renderRow({ untimed: [], onTimeoutCommit });

    const input = screen.getByRole("spinbutton", { name: "等待秒数" });
    await user.clear(input);
    await user.type(input, "10");
    await user.tab();
    await waitFor(() => expect(onTimeoutCommit).toHaveBeenLastCalledWith(60));
  });

  it("每类一行：一直等的行开关打开，其余显示秒数", async () => {
    const user = userEvent.setup();
    renderRow({ untimed: ["memory"] });
    await openModal(user);

    const memory = screen.getByTestId("card-timeout-row-memory");
    expect(within(memory).getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(within(memory).getByText("一直等")).toBeInTheDocument();

    const shell = screen.getByTestId("card-timeout-row-shell");
    expect(within(shell).getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(within(shell).getByText("120 秒")).toBeInTheDocument();
  });

  it("打开开关把该类加入一直等，保持类别顺序", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderRow({ untimed: ["memory"], onChange });
    await openModal(user);

    await user.click(within(screen.getByTestId("card-timeout-row-shell")).getByRole("switch"));
    expect(onChange).toHaveBeenLastCalledWith(["shell", "memory"]);
  });

  it("关掉开关把该类移回限时", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderRow({ untimed: ["shell", "browser"], timeoutSeconds: 60, onChange });
    await openModal(user);

    await user.click(within(screen.getByTestId("card-timeout-row-browser")).getByRole("switch"));
    expect(onChange).toHaveBeenLastCalledWith(["shell"]);
  });

  it("禁用时秒数和弹窗都不能动", () => {
    renderRow({ untimed: [], disabled: true });
    expect(screen.getByRole("button", { name: "按类别…" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "等待秒数" })).toBeDisabled();
  });

  it("点「完成」关闭弹窗", async () => {
    const user = userEvent.setup();
    renderRow({ untimed: [] });
    const dialog = await openModal(user);
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
