import { render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../../i18n";
import {
  EXT_AUDIT_NOTICE_TEST_ID,
  ExtAuditResetNotice,
  ExtCliKeptNote,
} from "../ExtAuditResetNotice";

const auditPendingCount = vi.hoisted(() => vi.fn());

vi.mock("../../../../../platform/issueExt", () => ({
  issueExtApi: { auditPendingCount },
}));
// 实名按钮从团队版专有模块表取（Me 是空实现），这里换成占位按钮，两种形态都能测。
vi.mock("../../../../../flavor/teamBilling", () => ({
  TEAM_BILLING: { RealNameWebButton: () => <button type="button">real-name</button> },
}));

describe("ExtAuditResetNotice（S21，Q10-A）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    auditPendingCount.mockReset();
  });

  it("有没上传的记录时提示条数（审计行 + 上下文包），未实名时说明卡在哪并给实名按钮", async () => {
    auditPendingCount.mockResolvedValue({
      audit: 2,
      context: 1,
      context_bytes: 10,
      blocked_real_name: 1,
    });
    render(<ExtAuditResetNotice />);
    const notice = await screen.findByTestId(EXT_AUDIT_NOTICE_TEST_ID);
    expect(notice.textContent).toContain("有 3 条外部操作审计记录还没上传");
    expect(notice.textContent).toContain("上传卡在：账号还没实名认证");
    expect(screen.getByRole("button", { name: "real-name" })).toBeTruthy();
  });

  it("没有待传记录或读失败时不渲染", async () => {
    auditPendingCount.mockResolvedValue({
      audit: 0,
      context: 0,
      context_bytes: 0,
      blocked_real_name: 0,
    });
    const { container, unmount } = render(<ExtAuditResetNotice />);
    await waitFor(() => expect(auditPendingCount).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
    unmount();

    auditPendingCount.mockRejectedValue(new Error("boom"));
    const second = render(<ExtAuditResetNotice />);
    await waitFor(() => expect(auditPendingCount).toHaveBeenCalledTimes(2));
    expect(second.container.innerHTML).toBe("");
  });

  it("外部工具自己的登录不在重置范围的说明总是显示", () => {
    render(<ExtCliKeptNote />);
    expect(screen.getByText(/外部平台工具自己保存的登录不在重置范围/)).toBeTruthy();
  });
});
