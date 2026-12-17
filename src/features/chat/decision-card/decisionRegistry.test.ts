import { Terminal } from "../../../shared/ui/icons";
import { describe, expect, it } from "vitest";
import { createDecisionRegistry, type DecisionKind } from "./decisionRegistry";

type Part = { toolName: string; command?: string };

function kind(name: string, toolName: string): DecisionKind<Part> {
  return {
    kind: name,
    match: (part) => part.toolName === toolName,
    icon: Terminal,
    titleKey: "permission.title",
    summary: (part) => part.command ?? part.toolName,
    navigable: true,
    batchable: false,
  };
}

describe("createDecisionRegistry", () => {
  it("按注册顺序匹配，先到先得；认不出返回 null（落回通用确认卡）", () => {
    const registry = createDecisionRegistry<Part>("approval");
    registry.register(kind("shell", "shell_execute"));
    registry.register(kind("any_shell", "shell_execute"));
    expect(registry.resolve({ toolName: "shell_execute" })?.kind).toBe("shell");
    expect(registry.resolve({ toolName: "unknown_tool" })).toBeNull();
    expect(registry.kinds()).toEqual(["shell", "any_shell"]);
  });

  it("卡头、镜像行、导航条共用同一句摘要", () => {
    const registry = createDecisionRegistry<Part>("approval");
    registry.register(kind("shell", "shell_execute"));
    const entry = registry.resolve({ toolName: "shell_execute", command: "npm run build" });
    expect(entry?.summary({ toolName: "shell_execute", command: "npm run build" })).toBe(
      "npm run build",
    );
  });

  it("pick：一批入参里按注册顺序挑卡，不按入参顺序", () => {
    const registry = createDecisionRegistry<Part>("approval");
    registry.register(kind("shell", "shell_execute"));
    registry.register(kind("file", "file_write"));
    const batch = [{ toolName: "file_write" }, { toolName: "shell_execute", command: "ls" }];
    const picked = registry.pick(batch);
    expect(picked?.entry.kind).toBe("shell");
    expect(picked?.input).toBe(batch[1]);
    expect(registry.pick([{ toolName: "unknown_tool" }])).toBeNull();
  });

  it("同一家族里 kind 重复直接报错", () => {
    const registry = createDecisionRegistry<Part>("approval");
    registry.register(kind("shell", "shell_execute"));
    expect(() => registry.register(kind("shell", "terminal"))).toThrow(/duplicate kind "shell"/);
  });
});
