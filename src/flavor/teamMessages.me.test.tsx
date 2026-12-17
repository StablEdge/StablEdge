/**
 * StablEdge Me 的消息中心模块表：消息中心整剥、标题栏「消息」入口不显示，
 * 本机提醒（`os-notify`）和点提醒打开待办页的副作用照常挂上。
 *
 * Me 的模块表不引用消息中心、审批、内容合规三个目录这一条由 `check-me-strip` 守（`.me.ts` 不在登记点里，
 * 引用被剥目录就失败），这里只管行为。
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const osNotifyEffects = vi.fn();
const issueNotifyEffects = vi.fn();

vi.mock("../features/os-notify/useOsNotifyEffects", () => ({
  useOsNotifyEffects: () => osNotifyEffects(),
}));
vi.mock("../features/issues/useIssueNotifyEffects", () => ({
  useIssueNotifyEffects: () => issueNotifyEffects(),
}));

describe("teamMessages（Me）", () => {
  it("常驻副作用只挂本机提醒，且不渲染任何东西", async () => {
    const { TEAM_MESSAGES } = await import("./teamMessages");
    const { MessageCenterEffects } = TEAM_MESSAGES;
    const { container } = render(<MessageCenterEffects />);
    expect(osNotifyEffects).toHaveBeenCalled();
    expect(issueNotifyEffects).toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("「消息」入口与内容合规两处都不显示", async () => {
    const { TEAM_MESSAGES } = await import("./teamMessages");
    const { MessageCenter, ContentAuditComposerLine, ContentAuditSettingsSection } = TEAM_MESSAGES;
    const { container } = render(
      <>
        <MessageCenter />
        <ContentAuditComposerLine />
        <ContentAuditSettingsSection />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
