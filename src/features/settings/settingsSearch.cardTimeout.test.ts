/**
 * 卡片等待时限从「运行方式」搬到「安全」（用户 11-17：「原来的设置里
 * 可以设置不限时的穿梭机消失了？！」）。搜索结果要跟着落到 模型与 Agent › 安全。
 * 12-01：等待秒数与逐类一直等合成一行「确认卡等待时长」，紧跟在「执行前确认」后面。
 */
import { beforeAll, describe, expect, it } from "vitest";
import { i18n, initI18n } from "../../i18n";
import { AGENT_SAFETY_SEARCH } from "./navigationAgentSafetySearch";
import { searchSettingsEntries, settingsHitPath } from "./settingsSearch";

const translate = (key: string) => i18n.t(key.includes(":") ? key : `settings:${key}`);
const items = (query: string) =>
  searchSettingsEntries(query, translate, false).filter((hit) => hit.kind === "item");

describe("设置搜索：确认卡等待时长", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("搜「确认卡等待时长」只落在 模型与 Agent › 安全", () => {
    const hits = items("确认卡等待时长").filter((item) => item.title === "确认卡等待时长");
    expect(hits.map((hit) => hit.page)).toEqual(["agent.safety"]);
    const [hit] = hits;
    expect(hit?.key).toBe("agent.safety:agent.cardTimeout.title");
    expect(hit && settingsHitPath(hit)).toBe("模型与 Agent › 安全");
  });

  it("安全页词条里，确认卡等待时长紧跟在执行前确认后面，等待秒数不再单独登记", () => {
    const at = AGENT_SAFETY_SEARCH.indexOf("agent.safety.title");
    expect(AGENT_SAFETY_SEARCH[at + 1]).toBe("agent.cardTimeout.title");
    expect(AGENT_SAFETY_SEARCH).not.toContain("agent.safety.timeout.title");
  });
});
