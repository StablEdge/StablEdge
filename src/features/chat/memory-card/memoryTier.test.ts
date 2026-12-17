import { describe, expect, it } from "vitest";
import {
  isMemoryReadCall,
  memoryDisplayName,
  memoryReadDetail,
  memoryTierLabelKey,
  memoryWriteAction,
  resolveMemoryTier,
} from "./memoryTier";
import { displayToolOutput } from "../tool-output/toolOutputDisplay";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key}${JSON.stringify(options)}` : key;

function entry(scope: string, kind: string, title = "合并规则") {
  return JSON.stringify({ id: "mem-1", scope, kind, title, text: "只允许 domode→internal" });
}

describe("resolveMemoryTier", () => {
  it.each([
    ["project", "deep", "memory.tier.projectDeep"],
    ["project", "experience", "memory.tier.projectExperience"],
    ["user", "deep", "memory.tier.userDeep"],
    ["user", "experience", "memory.tier.userExperience"],
  ])("保存回执里宿主回填的 %s / %s", (scope, kind, key) => {
    const input = JSON.stringify({ action: "append", scope: "user", text: "x" });
    const tier = resolveMemoryTier(input, `Memory saved to ${scope} scope. ${entry(scope, kind)}`);
    expect(tier).toEqual({ scope, kind });
    expect(memoryTierLabelKey(tier!)).toBe(key);
  });

  it("结果优先于入参：update 改了种类时以宿主返回为准", () => {
    const input = JSON.stringify({ action: "update", memory_id: "mem-1", kind: "experience" });
    expect(resolveMemoryTier(input, entry("project", "deep"))).toEqual({
      scope: "project",
      kind: "deep",
    });
  });

  it("forget 回执带档位", () => {
    const output = `Memory forgotten. ${entry("user", "experience")}`;
    expect(resolveMemoryTier('{"action":"forget"}', output)).toEqual({
      scope: "user",
      kind: "experience",
    });
  });

  it("旧消息没有回填时退回入参，入参也没有时返回 null", () => {
    const input = JSON.stringify({ action: "append", scope: "project", kind: "deep", text: "x" });
    expect(resolveMemoryTier(input, "Memory saved to project scope.")).toEqual({
      scope: "project",
      kind: "deep",
    });
    expect(resolveMemoryTier('{"action":"forget"}', "Memory forgotten.")).toBeNull();
    expect(resolveMemoryTier("{", undefined)).toBeNull();
  });

  it("读取整个范围只有范围，没有种类", () => {
    const tier = resolveMemoryTier('{"action":"read","scope":"user"}', '{"deep":[]}');
    expect(tier).toEqual({ scope: "user", kind: null });
    expect(memoryTierLabelKey(tier!)).toBe("memory.tier.user");
  });

  it("本对话记忆：不分种类，传了 kind 也只显示「本对话记忆」", () => {
    const threadEntry = JSON.stringify({
      id: "tm-0123456789ab",
      scope: "thread",
      text: "禁止 stash",
    });
    const input = JSON.stringify({
      action: "append",
      scope: "thread",
      kind: "deep",
      text: "禁止 stash",
    });
    const tier = resolveMemoryTier(input, `Memory saved to thread scope. ${threadEntry}`);
    expect(tier).toEqual({ scope: "thread", kind: null });
    expect(memoryTierLabelKey(tier!)).toBe("memory.tier.thread");
  });

  it("本对话记忆的 update / forget 没有回填时凭编号前缀认档位", () => {
    const input = JSON.stringify({ action: "forget", memory_id: "tm-0123456789ab" });
    expect(resolveMemoryTier(input, "Memory entry not found.")).toEqual({
      scope: "thread",
      kind: null,
    });
  });

  it("非法范围不当档位", () => {
    expect(resolveMemoryTier('{"action":"read","scope":"D:/x"}')).toBeNull();
  });
});

describe("动作识别", () => {
  it("统一工具与旧细粒度工具名", () => {
    expect(memoryWriteAction("memory", '{"action":"append"}')).toBe("append");
    expect(memoryWriteAction("memory_forget", "{}")).toBe("forget");
    expect(memoryWriteAction("memory", '{"action":"read"}')).toBeNull();
    expect(memoryWriteAction("text_file", '{"action":"append"}')).toBeNull();
    expect(isMemoryReadCall("memory", '{"action":"search"}')).toBe(true);
    expect(isMemoryReadCall("memory_read", "{}")).toBe(true);
  });

  it("读取行说明：搜索显示检索词，查看显示条目名", () => {
    expect(memoryReadDetail("memory", '{"action":"search","query":"合并"}')).toBe("合并");
    expect(memoryReadDetail("memory", '{"action":"get"}', entry("user", "deep"))).toBe("合并规则");
    expect(memoryReadDetail("memory", '{"action":"read","scope":"user"}')).toBe("");
  });

  it("记忆名：标题优先，旧参数名 note 也认", () => {
    expect(memoryDisplayName(JSON.stringify({ note: "  旧\n参数  " }))).toBe("旧 参数");
  });
});

describe("工具结果摘要带档位", () => {
  it("保存 / 更新 / 删除", () => {
    const append = JSON.stringify({ action: "append", scope: "project", kind: "deep", text: "x" });
    const saved = `Memory saved to project scope. ${entry("project", "deep")}`;
    expect(displayToolOutput("memory", append, saved, t)).toBe(
      'tool.output.memorySavedTierNamed{"tier":"memory.tier.projectDeep","name":"x"}',
    );
    const update = JSON.stringify({ action: "update", memory_id: "mem-1" });
    expect(displayToolOutput("memory", update, entry("user", "experience"), t)).toBe(
      'tool.output.memoryUpdatedTierNamed{"tier":"memory.tier.userExperience","name":"合并规则"}',
    );
    const forgotten = `Memory forgotten. ${entry("user", "deep")}`;
    expect(displayToolOutput("memory", '{"action":"forget"}', forgotten, t)).toBe(
      'tool.output.memoryForgottenTierNamed{"tier":"memory.tier.userDeep","name":"合并规则"}',
    );
  });

  it("本对话记忆的保存回执", () => {
    const append = JSON.stringify({ action: "append", scope: "thread", text: "截图保持 1920" });
    const saved = `Memory saved to thread scope. ${JSON.stringify({
      id: "tm-0123456789ab",
      scope: "thread",
      text: "截图保持 1920",
      revision: 1,
    })}`;
    expect(displayToolOutput("memory", append, saved, t)).toBe(
      'tool.output.memorySavedTierNamed{"tier":"memory.tier.thread","name":"截图保持 1920"}',
    );
  });
});
