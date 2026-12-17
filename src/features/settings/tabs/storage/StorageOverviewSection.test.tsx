import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";

const { storeState, loadStorageOverview, cleanupOldOutputs, saveConfig } = vi.hoisted(() => ({
  storeState: {
    config: {
      knowledgeBasePath: "D:/kb",
      accessScope: "restricted" as const,
      setupCompleted: true,
      outputRetentionDays: 30,
      aiRuntimeBudgetBytes: 64 * 1024 * 1024 * 1024,
    },
    storageOverview: {
      conversationsCount: 7,
      totalBytes: 1000,
      fileCount: 42,
      conversationsDir: "D:/user/conversations",
      userRoot: "D:/user",
      conversationsBytes: 400,
      worktreesBytes: 120,
      worktreesGitBytes: 90,
      databaseBytes: 60,
      cacheBytes: 30,
      pluginBytes: 250,
      aiRuntimeBytes: 100,
      otherBytes: 40,
      skippedEntries: 0,
      knowledgeBaseBytes: 9000,
      knowledgeBasePath: "D:/kb",
      fetchedAtMs: 0,
    },
    storageOverviewLoading: false,
  },
  loadStorageOverview: vi.fn(),
  cleanupOldOutputs: vi.fn(),
  saveConfig: vi.fn(),
}));

// 可回收影子仓库的统计在 ShadowOrphansCleanup.test.tsx 里测；这里让它为 0。
vi.mock("../../../../platform/invoke", () => ({
  invokeCmd: () =>
    Promise.resolve({ failedCount: 0, failedBytes: 0, goneCount: 0, goneBytes: 0, items: [] }),
}));

vi.mock("../../../../stores/configStore", () => ({
  useConfigStore: (selector: (s: unknown) => unknown) =>
    selector({ ...storeState, loadStorageOverview, cleanupOldOutputs, saveConfig }),
}));

import { StorageOverviewSection } from "./StorageOverviewSection";

describe("StorageOverviewSection", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    loadStorageOverview.mockReset();
    cleanupOldOutputs.mockReset();
    saveConfig.mockReset();
    storeState.config.outputRetentionDays = 30;
    storeState.storageOverview.skippedEntries = 0;
    storeState.storageOverviewLoading = false;
  });

  it("七个分项直接展示宿主口径，「其他」不再用总量去减", () => {
    const { container } = render(<StorageOverviewSection onResult={vi.fn()} />);

    // 不抄译文，只断言 i18n 键都命中——漏加键时 i18next 会把裸键渲染出来。
    expect(container.textContent).not.toMatch(/storage\.overview\./);

    for (const size of ["400 B", "120 B", "60 B", "30 B", "250 B", "100 B", "40 B"]) {
      expect(screen.getByText(size)).toBeInTheDocument();
    }
    // 占比：对话 400/1000。
    expect(screen.getByText("40%")).toBeInTheDocument();
    // 占比条每个非零分项一段。
    expect(container.querySelectorAll("[data-part]")).toHaveLength(7);
    // 子代理工作区说明里带上版本库数据的大小。
    expect(screen.getByText(/90 B/)).toBeInTheDocument();
  });

  it("有跳过的条目时提示数字可能偏小", () => {
    storeState.storageOverview.skippedEntries = 3;
    render(<StorageOverviewSection onResult={vi.fn()} />);
    expect(screen.getByText(/有 3 个文件或目录读不了/)).toBeInTheDocument();
  });

  it("重新统计强制绕过缓存", async () => {
    render(<StorageOverviewSection onResult={vi.fn()} />);
    loadStorageOverview.mockClear();
    await userEvent.setup().click(screen.getByRole("button", { name: /重新统计/ }));
    expect(loadStorageOverview).toHaveBeenCalledWith({ force: true });
  });

  it("知识库体积不被算进应用数据总量", () => {
    render(<StorageOverviewSection onResult={vi.fn()} />);
    // 9000B 独立展示；总量仍是 1000B，二者不相加。
    expect(screen.getByText("8.8 KB")).toBeInTheDocument();
    expect(screen.getByText("1000 B")).toBeInTheDocument();
  });

  it("保留天数可改并写回 user_config（只提交这一个字段，不带整份旧配置）", async () => {
    render(<StorageOverviewSection onResult={vi.fn()} />);
    const input = screen.getAllByRole("spinbutton")[1];
    const user = userEvent.setup();

    await user.clear(input);
    await user.type(input, "7");
    await user.tab();

    await waitFor(() => expect(saveConfig).toHaveBeenCalledWith({ outputRetentionDays: 7 }));
  });

  it("保留天数被夹到合法区间", async () => {
    render(<StorageOverviewSection onResult={vi.fn()} />);
    const input = screen.getAllByRole("spinbutton")[1];
    const user = userEvent.setup();

    await user.clear(input);
    await user.type(input, "9999");
    await user.tab();

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({ outputRetentionDays: 365 }),
      ),
    );
  });

  it("X3：点立即清理先确认，取消不清理", async () => {
    const user = userEvent.setup();
    render(<StorageOverviewSection onResult={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "立即清理" }));
    expect(screen.getByText("立即清理过期的产出文件？")).toBeInTheDocument();
    expect(screen.getByText(/删除 30 天前的 Agent 产出文件/)).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "取消" }).at(-1)!);

    expect(cleanupOldOutputs).not.toHaveBeenCalled();
    expect(screen.queryByText("立即清理过期的产出文件？")).not.toBeInTheDocument();
  });

  it("确认后才调用宿主清理并回报删除数", async () => {
    cleanupOldOutputs.mockResolvedValue({
      deleted_dirs: 2,
      deleted_files: 5,
      cutoff_date: "2024-01-01",
      failed_dirs: 0,
    });
    const onResult = vi.fn();
    render(<StorageOverviewSection onResult={onResult} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "立即清理" }));
    expect(cleanupOldOutputs).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "清理" }));

    await waitFor(() => expect(cleanupOldOutputs).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith({
        kind: "success",
        text: expect.stringContaining("5"),
      }),
    );
  });

  // 支9b：删不掉的日期目录宿主跳过并计数，其余照删；有跳过时提示按红字给，不闪成功。
  it("有跳过的日期目录时提示跳过数", async () => {
    cleanupOldOutputs.mockResolvedValue({
      deleted_dirs: 1,
      deleted_files: 4,
      cutoff_date: "2024-01-01",
      failed_dirs: 2,
    });
    const onResult = vi.fn();
    render(<StorageOverviewSection onResult={onResult} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "立即清理" }));
    await user.click(screen.getByRole("button", { name: "清理" }));

    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith(expect.stringContaining("有 2 个日期目录删不掉")),
    );
  });

  it("part=usage 只有统计与分项，不带预算、保留与清理", () => {
    render(<StorageOverviewSection part="usage" onResult={vi.fn()} />);
    expect(screen.getByText("400 B")).toBeInTheDocument();
    expect(screen.queryAllByRole("spinbutton")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "立即清理" })).toBeNull();
  });

  it("part=cleanup 只有预算、保留与清理，不带统计", () => {
    render(<StorageOverviewSection part="cleanup" onResult={vi.fn()} />);
    expect(screen.getAllByRole("spinbutton")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "立即清理" })).toBeInTheDocument();
    expect(screen.queryByText("400 B")).toBeNull();
  });

  it("12-01：「空间与清理」页不再显示「存储概览」标题和统计口径说明", () => {
    render(<StorageOverviewSection part="cleanup" onResult={vi.fn()} />);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText(/存储概览/)).toBeNull();
    expect(screen.queryByText(/七项/)).toBeNull();
    expect(screen.queryByRole("button", { name: "了解更多" })).toBeNull();
  });

  it("12-01：「占用」页不挂同义标题，口径一行，细节收进了解更多；不再挂「统计结果会保留」", async () => {
    render(<StorageOverviewSection part="usage" onResult={vi.fn()} />);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText(/统计结果会保留/)).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "了解更多" }));
    expect(await screen.findByText(/应用目录的总占用/)).toBeInTheDocument();
  });
});
