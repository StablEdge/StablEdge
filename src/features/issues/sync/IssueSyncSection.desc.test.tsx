import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(async () => []) }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { initI18n } from "../../../i18n";
import { IssueSyncSection } from "./IssueSyncSection";
import { useIssueSyncStore } from "./issueSyncStore";

describe("任务同步设置页说明（Q306 / Q307）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
  });

  it("说明写明：按任务选择且默认内置、用本人令牌以本人身份发出、同事派来的默认内置", () => {
    render(<IssueSyncSection />);
    // 12-01：常驻一句话，完整说明收进「了解更多」。
    expect(screen.getByText("每个任务可单独选择是否同步，默认不外发。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "了解更多" }));
    const desc = screen.getByText((text) => text.startsWith("在这里连接 GitHub 或飞书项目"));
    const text = desc.textContent ?? "";
    expect(text).toContain("每个任务可以单独选择要不要同步过去");
    expect(text).toContain("默认是内置，不外发");
    expect(text).toContain("你自己的令牌，以你的身份发出");
    expect(text).toContain("同事派来的任务默认是内置，不会以你的身份再同步一份");
  });
});
