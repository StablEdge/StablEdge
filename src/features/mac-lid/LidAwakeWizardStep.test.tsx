import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { UNSUPPORTED_LID_AWAKE_STATUS, type LidAwakeStatus } from "../../platform/lidAwake";
import { AppModal } from "../../shared/ui/AppModal";
import { MAC_LID_TESTID } from "./constants";
import { LID_LOGIN_ITEM_APP } from "./LidApprovalRow";
import { LidAwakeWizardStep } from "./LidAwakeWizardStep";
import type { LidAwakeController } from "./useLidAwake";

const pending: LidAwakeStatus = {
  ...UNSUPPORTED_LID_AWAKE_STATUS,
  supported: true,
  unsupportedReason: null,
  helper: "requires_approval",
  state: "needs_approval",
  config: { enabled: true, batteryThreshold: 20, thermalGuard: true },
};
const active: LidAwakeStatus = { ...pending, helper: "enabled", state: "active" };

function controller(status: LidAwakeStatus): LidAwakeController {
  return {
    status,
    busy: false,
    error: null,
    update: vi.fn(() => Promise.resolve()),
    openLoginItems: vi.fn(() => Promise.resolve()),
    uninstall: vi.fn(() => Promise.resolve()),
  };
}

function view(ctl: LidAwakeController) {
  return (
    <AppModal onClose={() => undefined}>
      <LidAwakeWizardStep controller={ctl} onSkip={() => undefined} onDone={() => undefined} />
    </AppModal>
  );
}

/** 保护清单 §47 / §98：允许后台助手的引导（12-17 用户定稿：不用彩色提示条）。 */
describe("LidAwakeWizardStep · 允许引导", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
  });

  it("待允许：卡片里一行路径 + 打开系统设置，名称用本版的应用名，「找不到？」折叠", () => {
    const ctl = controller(pending);
    render(view(ctl));
    const row = screen.getByTestId(MAC_LID_TESTID.APPROVAL);
    expect(row.textContent).toContain("允许在后台");
    expect(row.textContent).toContain(`「${LID_LOGIN_ITEM_APP}」`);
    expect(row.textContent).not.toContain("Hangzhou Wainao");
    expect(row.className).not.toMatch(/warning/);
    const stuck = screen.getByTestId(MAC_LID_TESTID.APPROVAL_STUCK);
    expect(stuck.tagName).toBe("DETAILS");
    expect((stuck as HTMLDetailsElement).open).toBe(false);

    fireEvent.click(screen.getByTestId(MAC_LID_TESTID.APPROVAL_OPEN));
    fireEvent.click(screen.getByTestId(MAC_LID_TESTID.APPROVAL_REOPEN));
    expect(ctl.openLoginItems).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId(MAC_LID_TESTID.DONE).textContent).toBe("稍后再说");
    expect(screen.getByTestId("mac-lid-status").dataset.tone).toBe("warning");
  });

  it("本页里从待允许变成生效：那一行消失，状态变成正在生效，按钮变回完成，没有额外提示框", () => {
    const { rerender } = render(view(controller(pending)));
    rerender(view(controller(active)));
    expect(screen.queryByTestId(MAC_LID_TESTID.APPROVAL)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    const status = screen.getByTestId("mac-lid-status");
    expect(status.dataset.tone).toBe("active");
    expect(status.textContent).toContain("正在生效");
    expect(screen.getByTestId(MAC_LID_TESTID.DONE).textContent).toBe("完成");
  });

  it("没有放包里、输入密码之类的多余提醒", () => {
    render(view(controller(active)));
    expect(document.body.textContent).not.toContain("放进包里");
    expect(document.body.textContent).not.toContain("合上盖子，手机照样能用");
  });
});
