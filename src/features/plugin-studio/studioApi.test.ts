import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { startStudioPreview } from "./studioApi";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
});

describe("startStudioPreview", () => {
  it("把勾选的本电脑模式 Worker id 原样交给宿主", async () => {
    await startStudioPreview(["local-a", "local-b"]);

    expect(invokeCmd).toHaveBeenCalledOnce();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STUDIO_PREVIEW_START, {
      localModeWorkers: ["local-a", "local-b"],
    });
  });

  it("一个都没勾时传空列表，而不是省略参数", async () => {
    await startStudioPreview([]);

    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STUDIO_PREVIEW_START, {
      localModeWorkers: [],
    });
  });
});
