/**
 * 设置搜索能找到「运行命令的默认规则」这一节和里面的白名单那一行，结果都落在 模型与 Agent › 安全；
 * 这一页原有的词条（拆到 navigationAgentSafetySearch 之后）照样搜得到。
 */
import { beforeAll, describe, expect, it } from "vitest";
import { i18n, initI18n } from "../../i18n";
import { AGENT_SAFETY_SEARCH } from "./navigationAgentSafetySearch";
import { searchSettingsEntries, settingsHitPath } from "./settingsSearch";

const translate = (key: string) => i18n.t(key.includes(":") ? key : `settings:${key}`);
const items = (query: string) =>
  searchSettingsEntries(query, translate, false).filter((hit) => hit.kind === "item");

describe("设置搜索：运行命令的默认规则", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("搜「白名单」找到「白名单中的同事」那一行", () => {
    const hit = items("白名单").find((item) => item.title === "白名单中的同事");
    expect(hit?.page).toBe("agent.safety");
    expect(hit?.key).toBe("agent.safety:agent.dispatchRules.allowlist.title");
    expect(hit && settingsHitPath(hit)).toBe("模型与 Agent › 安全");
  });

  it("搜「运行命令」找到这一节", () => {
    const hit = items("运行命令").find((item) => item.title === "运行命令的默认规则");
    expect(hit?.page).toBe("agent.safety");
  });

  it("这一页登记的每个词条都有文案，都能按自己的标题搜到", () => {
    for (const key of AGENT_SAFETY_SEARCH) {
      const title = translate(key);
      expect(title).not.toBe(key);
      expect(items(title).map((item) => item.key)).toContain(`agent.safety:${key}`);
    }
  });
});
