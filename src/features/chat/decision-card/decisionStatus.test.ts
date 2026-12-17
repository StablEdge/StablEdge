import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DECISION_STATUSES,
  DECISION_STATUS_META,
  isDecisionStatus,
  isDecisionWaiting,
  toDecisionStatus,
} from "./decisionStatus";

const ZH_CN_CHAT = JSON.parse(
  readFileSync(resolve("src/i18n/locales/zh-CN/chat.json"), "utf8"),
) as Record<string, string>;

describe("待你确认卡的状态表", () => {
  it("每个状态都有状态词、色调和结局图标，状态词在 zh-CN 里有文案", () => {
    for (const status of DECISION_STATUSES) {
      const meta = DECISION_STATUS_META[status];
      expect(ZH_CN_CHAT[meta.labelKey], status).toBeTruthy();
      expect(meta.tone).toBeTruthy();
      expect(meta.icon).toBeTruthy();
    }
  });

  it("等待中一律叫「待确认」（用户 11-17 定），提问卡也一样", () => {
    expect(ZH_CN_CHAT[DECISION_STATUS_META.waiting.labelKey]).toBe("待确认");
    expect(DECISION_STATUS_META.waiting.tone).toBe("wait");
    expect(isDecisionWaiting("waiting")).toBe(true);
    expect(isDecisionWaiting("approved")).toBe(false);
  });

  it("旧状态字段统一换算，认不出的按已取消兜底，不会重新出按钮", () => {
    expect(toDecisionStatus("pending")).toBe("waiting");
    expect(toDecisionStatus("denied")).toBe("rejected");
    expect(toDecisionStatus("expired")).toBe("expired");
    expect(toDecisionStatus("canceled")).toBe("cancelled");
    expect(toDecisionStatus("something_new")).toBe("cancelled");
    expect(toDecisionStatus(undefined)).toBe("cancelled");
  });

  it("第二批借外壳的卡：模型失败记「失败」、插件续跑记「已继续」", () => {
    expect(ZH_CN_CHAT[DECISION_STATUS_META.failed.labelKey]).toBe("失败");
    expect(DECISION_STATUS_META.failed.tone).toBe("bad");
    expect(ZH_CN_CHAT[DECISION_STATUS_META.resumed.labelKey]).toBe("已继续");
    expect(toDecisionStatus("failed")).toBe("failed");
    expect(toDecisionStatus("resumed")).toBe("resumed");
  });

  it("isDecisionStatus 只认表里的状态", () => {
    expect(isDecisionStatus("answered")).toBe(true);
    expect(isDecisionStatus("pending")).toBe(false);
    expect(isDecisionStatus(1)).toBe(false);
  });
});
