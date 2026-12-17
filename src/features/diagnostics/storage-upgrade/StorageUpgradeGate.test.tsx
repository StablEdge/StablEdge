import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageUpgradeProgress } from "../../../api/diagnostics";
import { STORAGE_UPGRADE_POLL_MS, StorageUpgradeGate } from "./StorageUpgradeGate";
import { overallPercent, stepPercent } from "./stepPercent";
import { useSplashDemanded } from "../../startup-splash/splashDemand";

function DemandProbe() {
  return <output data-testid="splash-demand">{String(useSplashDemanded())}</output>;
}

const mocks = vi.hoisted(() => ({
  getStorageUpgradeProgress: vi.fn(),
  t: vi.fn((key: string) => key),
}));

vi.mock("../../../api/diagnostics", () => ({
  getStorageUpgradeProgress: mocks.getStorageUpgradeProgress,
}));

vi.mock("../../../i18n", () => ({ initI18n: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../../i18n/detectLocale", () => ({
  resolveSystemLocale: vi.fn().mockResolvedValue("zh-CN"),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

const progress = (
  phase: StorageUpgradeProgress["phase"],
  done = 0,
  total = 0,
  legacyLogCleanup: StorageUpgradeProgress["legacyLogCleanup"] = null,
): StorageUpgradeProgress => ({
  phase,
  done,
  total,
  legacyLogCleanup,
});

const FREED_BYTES = 27 * 1024 * 1024;

/** 阶段名同时出现在进度线和步骤清单里；断言当前阶段时只看进度线上的那一处。 */
const PHASE_LABEL = { selector: "[data-phase]" };

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.getStorageUpgradeProgress.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("StorageUpgradeGate", () => {
  it("没有进行中的升级时直接放行", async () => {
    mocks.getStorageUpgradeProgress.mockResolvedValue(null);
    render(
      <StorageUpgradeGate>
        <div>app</div>
      </StorageUpgradeGate>,
    );
    await flush();
    expect(screen.getByText("app")).toBeTruthy();
    expect(mocks.getStorageUpgradeProgress).toHaveBeenCalledTimes(1);
  });

  it("升级期间只显示进度页，结束后才挂载应用", async () => {
    mocks.getStorageUpgradeProgress
      .mockResolvedValueOnce(progress("backup", 50, 200))
      .mockResolvedValueOnce(progress("convert", 120, 234))
      .mockResolvedValueOnce(null);
    render(
      <StorageUpgradeGate>
        <div>app</div>
      </StorageUpgradeGate>,
    );
    await flush();
    expect(screen.queryByText("app")).toBeNull();
    expect(screen.getByText("upgrade.title")).toBeTruthy();
    expect(screen.getByText("upgrade.phase.backup", PHASE_LABEL)).toBeTruthy();
    expect(screen.getByText("6%")).toBeTruthy();
    expect(screen.queryByTestId("legacy-log-freed")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STORAGE_UPGRADE_POLL_MS);
    });
    expect(screen.getByText("upgrade.phase.convert", PHASE_LABEL)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("55");
    const stepState = (step: string) =>
      document.querySelector(`[data-step="${step}"]`)?.getAttribute("data-state");
    expect(stepState("backup")).toBe("done");
    expect(stepState("convert")).toBe("running");
    expect(stepState("starting")).toBe("pending");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STORAGE_UPGRADE_POLL_MS);
    });
    expect(screen.getByText("app")).toBeTruthy();
  });

  it("清理遗留日志后显示释放的空间，并在后续阶段保留", async () => {
    const removed = { outcome: "removed" as const, freedBytes: FREED_BYTES };
    mocks.getStorageUpgradeProgress
      .mockResolvedValueOnce(progress("cleanup", 0, 1))
      .mockResolvedValueOnce(progress("backup", 0, 10, removed))
      .mockResolvedValueOnce(null);
    render(
      <StorageUpgradeGate>
        <div>app</div>
      </StorageUpgradeGate>,
    );
    await flush();
    expect(screen.getByText("upgrade.phase.cleanup", PHASE_LABEL)).toBeTruthy();
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.queryByTestId("legacy-log-freed")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STORAGE_UPGRADE_POLL_MS);
    });
    expect(screen.getByText("upgrade.phase.backup", PHASE_LABEL)).toBeTruthy();
    expect(mocks.t).toHaveBeenCalledWith("upgrade.legacyLogFreed", { size: "27.0 MB" });
    expect(screen.getByTestId("legacy-log-freed")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STORAGE_UPGRADE_POLL_MS);
    });
    expect(screen.getByText("app")).toBeTruthy();
  });

  it("遗留日志没删掉时不显示释放空间", async () => {
    mocks.getStorageUpgradeProgress.mockResolvedValue(
      progress("convert", 1, 2, { outcome: "kept", freedBytes: 0 }),
    );
    render(
      <StorageUpgradeGate>
        <div>app</div>
      </StorageUpgradeGate>,
    );
    await flush();
    expect(screen.getByText("upgrade.phase.convert", PHASE_LABEL)).toBeTruthy();
    expect(screen.queryByTestId("legacy-log-freed")).toBeNull();
  });

  it("本次账号不需要转换时只显示加载，不弹升级页", async () => {
    mocks.getStorageUpgradeProgress
      .mockResolvedValueOnce(progress("preparing"))
      .mockResolvedValueOnce(null);
    render(
      <>
        <StorageUpgradeGate>
          <div>app</div>
        </StorageUpgradeGate>
        <DemandProbe />
      </>,
    );
    // 第一次探测返回前就是整页等待：登记加载画面，不转圈（以前 Ctrl+R 时这里闪一下转圈）。
    expect(screen.getByTestId("splash-demand")).toHaveTextContent("true");
    expect(document.querySelector(".animate-spin")).toBeNull();
    await flush();
    expect(screen.queryByText("upgrade.title")).toBeNull();
    expect(screen.queryByText("app")).toBeNull();
    expect(screen.getByTestId("splash-demand")).toHaveTextContent("true");
    expect(document.querySelector(".animate-spin")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STORAGE_UPGRADE_POLL_MS);
    });
    expect(screen.getByText("app")).toBeTruthy();
    expect(screen.getByTestId("splash-demand")).toHaveTextContent("false");
  });

  it("探测失败时放行，交给启动失败闸门处理", async () => {
    mocks.getStorageUpgradeProgress.mockRejectedValue(new Error("ipc down"));
    render(
      <StorageUpgradeGate>
        <div>app</div>
      </StorageUpgradeGate>,
    );
    await flush();
    expect(screen.getByText("app")).toBeTruthy();
  });
});

describe("stepPercent", () => {
  it("没有总量时返回 null（不确定进度）", () => {
    expect(stepPercent(progress("starting"))).toBeNull();
    expect(stepPercent(progress("backup", 1, 3))).toBe(33);
    expect(stepPercent(progress("convert", 5, 5))).toBe(100);
  });
});

describe("overallPercent", () => {
  it("按阶段区间换算总进度，完成前不到 100", () => {
    expect(overallPercent(progress("preparing"))).toBe(0);
    expect(overallPercent(progress("cleanup", 0, 1))).toBe(0);
    expect(overallPercent(progress("cleanup", 1, 1))).toBe(3);
    expect(overallPercent(progress("backup"))).toBe(3);
    expect(overallPercent(progress("backup", 50, 200))).toBe(6);
    expect(overallPercent(progress("backup", 1, 1))).toBe(15);
    expect(overallPercent(progress("convert", 117, 234))).toBe(55);
    expect(overallPercent(progress("starting"))).toBe(95);
  });
});
