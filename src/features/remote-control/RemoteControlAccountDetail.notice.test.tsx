import { fireEvent, within } from "@testing-library/react";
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

import { TELEGRAM, WECHAT, boxOf, health, renderDetail } from "./accountDetailTestHarness";

// 横幅迁走后的说明位置：登录失效 / 缺凭据写在凭据（登录方式）区。修复入口与页脚见 .repair.test.tsx。
describe("账号详情：状态说明写在能修复它的区块里，没有横幅", () => {
  it("微信登录失效：说明在登录方式区、重扫按钮上方；没有横幅和第二个重扫按钮", () => {
    const onRescan = vi.fn();
    const { detail } = renderDetail(
      WECHAT,
      health({ tag: "expired", problem: "expired", action: "rescan" }),
      { onRescan },
    );
    expect(detail.queryByTestId("detail-status-alert")).toBeNull();
    const notice = detail.getByTestId("detail-notice");
    expect(notice).toHaveTextContent("channel.detail.expiredQrBody");
    expect(notice).toHaveClass("text-danger");
    const box = boxOf(notice);
    expect(box).toHaveTextContent("channel.remoteControl.credentialTitle");
    // 说明在按钮上方，且整个弹窗只有这一个重扫入口。
    const rescan = within(box).getByRole("button", { name: "channel.detail.rescanLogin" });
    expect(notice.compareDocumentPosition(rescan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(detail.queryByRole("button", { name: "channel.issues.actionRescan" })).toBeNull();
    fireEvent.click(rescan);
    expect(onRescan).toHaveBeenCalledTimes(1);
    // 标题旁标签与页签红点保留；「连接」区不再有状态行。
    expect(detail.getAllByText("channel.accountTag.expired")).toHaveLength(1);
    expect(detail.getByRole("tab", { name: /channel\.detail\.tab\.conn/ })).toHaveTextContent("!");
    expect(detail.queryByText("channel.detail.state")).toBeNull();
    expect(detail.queryByText("channel.detail.footer")).toBeNull();
  });

  it("填凭据的渠道凭据被拒：说明在凭据区，「保存凭据」就在同一区块", () => {
    const { detail } = renderDetail(
      TELEGRAM,
      health({ tag: "expired", problem: "expired", action: "credential" }),
    );
    const notice = detail.getByTestId("detail-notice");
    expect(notice).toHaveTextContent("channel.detail.expiredCredentialBody");
    const box = boxOf(notice);
    expect(within(box).getByLabelText("channel.secret")).toBeTruthy();
    expect(within(box).getByRole("button", { name: "channel.saveSecret" })).toBeTruthy();
  });

  it("缺凭据：凭据区写出具体原因", () => {
    const { detail } = renderDetail(
      TELEGRAM,
      health({ tag: "attention", problem: "secretMissing", action: "credential" }),
    );
    const notice = detail.getByTestId("detail-notice");
    expect(notice).toHaveTextContent("channel.issues.secretMissing");
    expect(within(boxOf(notice)).getByLabelText("channel.secret")).toBeTruthy();
  });
});
