/**
 * X10：升级后的数据异常提示放在「数据与存储 › 占用」和「数据找回」两页顶部，
 * 只在有未确认异常时出现，同一页只有一份。各小节换成占位，只锁组合。
 * 插件的数据位置和文件上限已收回「系统与插件 › 插件」，这里只留指路；「导出对话数据」
 * 挪到了「高级与诊断 › 诊断」，数据找回页不再带。
 */
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const status = vi.hoisted(() => ({ count: 0 }));

vi.mock("../data-recovery/LaunchIntegrityNotice", () => ({
  LaunchIntegrityNotice: () =>
    status.count > 0 ? <div data-testid="launch-integrity-notice">notice</div> : null,
}));
vi.mock("./StorageOverviewSection", () => ({
  StorageOverviewSection: ({ part }: { part?: string }) => <div>overview-{part}</div>,
}));
vi.mock("../data-recovery/DataRecoverySection", () => ({
  DataRecoverySection: () => <div>recovery-stub</div>,
}));
vi.mock("../files/ConversationExportSection", () => ({
  ConversationExportSection: () => <div>export-stub</div>,
}));
vi.mock("./ResetUserDataSection", () => ({ ResetUserDataSection: () => <div>reset-stub</div> }));
// 指路那一行只在开放插件的系统上有；门禁也在 Linux 上跑，固定成非 Linux（Linux 见 StorageTab.host.test.tsx）。
vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));
vi.mock("../../ui/SettingsPageLink", () => ({
  SettingsPageNote: ({ i18nKey, page }: { i18nKey: string; page: string }) => (
    <div>
      {i18nKey}→{page}
    </div>
  ),
}));

import {
  DataExportPage,
  StorageCleanupPage,
  StorageDangerPage,
  StorageUsagePage,
} from "./StorageTab";

describe("StorageTab · 数据异常提示", () => {
  beforeEach(() => {
    status.count = 0;
  });

  it("数据找回页：有异常时顶部只有一份提示", async () => {
    status.count = 2;
    const { container } = render(<DataExportPage />);
    await waitFor(() => expect(screen.getAllByTestId("launch-integrity-notice")).toHaveLength(1));
    const layout = container.firstElementChild;
    expect(layout?.firstElementChild).toBe(screen.getByTestId("launch-integrity-notice"));
    expect(screen.getByText("recovery-stub")).toBeTruthy();
    expect(screen.queryByText("export-stub")).toBeNull();
  });

  it("占用页：有异常时在顶部提示", () => {
    status.count = 1;
    const { container } = render(<StorageUsagePage />);
    expect(screen.getAllByTestId("launch-integrity-notice")).toHaveLength(1);
    expect(container.firstElementChild?.firstElementChild).toBe(
      screen.getByTestId("launch-integrity-notice"),
    );
  });

  it("没有异常时两页都不出现提示", () => {
    render(<StorageUsagePage />);
    render(<DataExportPage />);
    expect(screen.queryByTestId("launch-integrity-notice")).toBeNull();
  });

  it("空间与清理、危险操作页不带提示", () => {
    status.count = 3;
    render(<StorageCleanupPage />);
    render(<StorageDangerPage />);
    expect(screen.queryByTestId("launch-integrity-notice")).toBeNull();
  });

  it("空间与清理页末尾留一行指向插件存储的链接", () => {
    render(<StorageCleanupPage />);
    expect(screen.getByText("storage.pluginMoved→system.plugins")).toBeTruthy();
  });
});
