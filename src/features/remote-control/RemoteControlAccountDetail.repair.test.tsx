import { cleanup, fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/channel", () => ({
  getAccountInboundStatus: vi.fn().mockResolvedValue([]),
  getConnectorStatus: vi.fn().mockResolvedValue(null),
  restartConnector: vi.fn().mockResolvedValue(null),
}));
vi.mock("./ConnectionModelField", () => ({
  ConnectionModelField: ({ value }: { value: string | null | undefined }) => (
    <div data-testid="model-field">{value ? "model" : "channel.model.required"}</div>
  ),
}));

import type { ConnectorAccountConfig } from "../../generated/commands";
import { TELEGRAM, boxOf, health, renderDetail } from "./accountDetailTestHarness";
import type { AccountHealth } from "./accountHealth";

// 修复入口（重试 / 选模型 / 启用）与「已保存」反馈；凭据类说明位置见 .notice.test.tsx。
describe("账号详情：修复入口留在区块里，弹窗没有页脚", () => {
  it("连不上：原因与「立即重试」都在「连接」区", () => {
    const onRetry = vi.fn();
    const { detail } = renderDetail(
      TELEGRAM,
      health({ tag: "unreachable", problem: "unreachable", code: "X_UNKNOWN", retry: true }),
      { onRetry },
    );
    const notice = detail.getByTestId("detail-notice");
    expect(notice).toHaveTextContent("X_UNKNOWN");
    const box = boxOf(notice);
    expect(box).toHaveTextContent("channel.detail.connection");
    fireEvent.click(within(box).getByRole("button", { name: "channel.statusBar.retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("没选模型：连接页没有说明，Agent 页签带角标，模型项自己说必须选", () => {
    const { detail } = renderDetail(
      { ...TELEGRAM, model_key: null } as ConnectorAccountConfig,
      health({ tag: "setup", problem: "modelMissing", action: "model" }),
      { initialTab: "agent" },
    );
    expect(detail.getByRole("tab", { name: /channel\.detail\.tab\.agent/ })).toHaveTextContent("!");
    expect(detail.getByTestId("model-field")).toHaveTextContent("channel.model.required");
    fireEvent.click(detail.getByRole("tab", { name: /channel\.detail\.tab\.conn/ }));
    expect(detail.queryByTestId("detail-notice")).toBeNull();
  });

  it("已停用：说明与「启用」都在「高级」的危险操作区", () => {
    const { detail, onPatch } = renderDetail(
      { ...TELEGRAM, enabled: false } as ConnectorAccountConfig,
      health({ tag: "disabled", action: "enable" }),
    );
    expect(detail.queryByTestId("detail-notice")).toBeNull();
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.adv" }));
    const notice = detail.getByTestId("detail-notice");
    expect(notice).toHaveTextContent("channel.card.disabledHint");
    const box = boxOf(notice);
    fireEvent.click(within(box).getAllByRole("button", { name: "channel.statusBar.enable" })[0]);
    expect(onPatch).toHaveBeenCalledWith({ enabled: true });
  });

  it("标题状态标签与卡片同色：连接中 / 未配完不是蓝色，断开是 bad", () => {
    const toneOf = (tag: AccountHealth["tag"]) => {
      const { detail } = renderDetail(TELEGRAM, health({ tag }));
      const tone = detail
        .getByText(`channel.accountTag.${tag}`)
        .closest("[data-status-tone]")
        ?.getAttribute("data-status-tone");
      cleanup();
      return tone;
    };
    expect(toneOf("connecting")).toBe("ok");
    expect(toneOf("setup")).toBe("ok");
    expect(toneOf("unreachable")).toBe("bad");
  });

  it("改完设置在标题标签旁闪「已保存」，弹窗没有页脚", async () => {
    const { detail, onPatch } = renderDetail(TELEGRAM, health({}), { initialTab: "agent" });
    expect(detail.queryByText("channel.detail.saved")).toBeNull();
    fireEvent.click(detail.getByLabelText("channel.remoteControl.sendFilesLabel"));
    expect(onPatch).toHaveBeenCalled();
    expect(await detail.findByText("channel.detail.saved")).toBeTruthy();
    expect(detail.queryByText("channel.detail.footer")).toBeNull();
  });
});
