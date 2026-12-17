import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import type { ExecContext } from "../../engine/types";
import { execCode } from "./code";

const invokeCmd = vi.fn();
vi.mock("../../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

function codeNode(config: Record<string, unknown>): Node<WorkflowNodeData> {
  return {
    id: "code_1",
    position: { x: 0, y: 0 },
    data: { config },
  } as unknown as Node<WorkflowNodeData>;
}

function ctx(): ExecContext {
  return {
    outputs: new Map(),
    cancelled: () => false,
    updateStatus: () => undefined,
    updateProgress: () => undefined,
    log: vi.fn(),
  };
}

describe("execCode", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
  });

  it("runs JavaScript on the host with the bundled node (Q-265)", async () => {
    invokeCmd.mockResolvedValue({ doubled: 4 });
    const node = codeNode({ language: "javascript", code: "return { doubled: input.n * 2 };" });
    await expect(execCode(node, { input: { n: 2 } }, ctx())).resolves.toEqual({
      output: { doubled: 4 },
    });
    expect(invokeCmd).toHaveBeenCalledWith("code_node_run", {
      language: "javascript",
      code: "return { doubled: input.n * 2 };",
      input: { n: 2 },
    });
  });

  it("defaults to JavaScript and passes the whole input map when no input port", async () => {
    invokeCmd.mockResolvedValue(null);
    await execCode(codeNode({ code: "return 1;" }), { a: 1 }, ctx());
    expect(invokeCmd).toHaveBeenCalledWith("code_node_run", {
      language: "javascript",
      code: "return 1;",
      input: { a: 1 },
    });
  });

  it("runs Python on the host", async () => {
    invokeCmd.mockResolvedValue(42);
    const node = codeNode({ language: "python", code: "output = 42" });
    await expect(execCode(node, {}, ctx())).resolves.toEqual({ output: 42 });
    expect(invokeCmd.mock.calls[0]?.[1]).toMatchObject({ language: "python" });
  });

  it("wraps host failures and rejects empty code without calling the host", async () => {
    invokeCmd.mockRejectedValue(new Error("CODE_RUN_SNIPPET_ERROR: boom"));
    const node = codeNode({ language: "javascript", code: "throw new Error('boom')" });
    await expect(execCode(node, {}, ctx())).rejects.toThrow(
      "代码执行失败: CODE_RUN_SNIPPET_ERROR: boom",
    );
    invokeCmd.mockReset();
    await expect(execCode(codeNode({ code: "  " }), {}, ctx())).rejects.toThrow("代码为空");
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
