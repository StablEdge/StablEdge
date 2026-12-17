/** `skills_used`：本轮技能使用计数整批写入一次。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";

const invokeCmd = vi.hoisted(() => vi.fn());
const emitUiEvent = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/emit", () => ({
  emitUiEvent: (...args: unknown[]) => emitUiEvent(...args),
}));

import { handleSkillsUsed } from "./streamMisc";

describe("handleSkillsUsed", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    emitUiEvent.mockReset();
    emitUiEvent.mockResolvedValue(undefined);
  });

  it("去重后一次批量写入，并广播技能变更", async () => {
    invokeCmd.mockResolvedValue(undefined);
    handleSkillsUsed({ names: ["pdf", "", "docx", "pdf", 3] });
    await vi.waitFor(() => expect(emitUiEvent).toHaveBeenCalled());
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.SKILL_DB_RECORD_USAGE_BATCH, {
      names: ["pdf", "docx"],
    });
    expect(emitUiEvent).toHaveBeenCalledWith(EVENT.UI.SKILLS_CHANGED, {});
  });

  it("写入失败只记日志，仍广播", async () => {
    invokeCmd.mockRejectedValue(new Error("database is locked"));
    handleSkillsUsed({ names: ["pdf"] });
    await vi.waitFor(() => expect(emitUiEvent).toHaveBeenCalled());
    expect(invokeCmd).toHaveBeenCalledTimes(1);
  });

  it("没有合法技能名时不调用宿主", () => {
    handleSkillsUsed({ names: [] });
    handleSkillsUsed({});
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
