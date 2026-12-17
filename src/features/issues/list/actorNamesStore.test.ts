import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));

import { useActorNamesStore } from "./actorNamesStore";

describe("actorNamesStore（待办历史 F5）", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    useActorNamesStore.setState({ names: new Map() });
  });

  it("读宿主的发起人名字，按任务 id 查", async () => {
    invokeCmd.mockResolvedValue([{ issueId: "i-1", actorDisplay: "张三" }]);
    await useActorNamesStore.getState().refresh();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_ACTOR_NAMES);
    expect(useActorNamesStore.getState().names.get("i-1")).toBe("张三");
  });

  it("失败或回的不是列表时保留上次的", async () => {
    invokeCmd.mockResolvedValueOnce([{ issueId: "i-1", actorDisplay: "张三" }]);
    await useActorNamesStore.getState().refresh();
    invokeCmd.mockRejectedValueOnce(new Error("host down"));
    await useActorNamesStore.getState().refresh();
    invokeCmd.mockResolvedValueOnce(null);
    await useActorNamesStore.getState().refresh();
    expect(useActorNamesStore.getState().names.get("i-1")).toBe("张三");
  });
});
