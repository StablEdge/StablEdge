import { describe, expect, it } from "vitest";
import {
  auditGraphVarRefs,
  collectVarRefs,
  TEMPLATED_CONFIG_FIELDS,
  withVarRefIssues,
  type AuditNode,
} from "./varRefAudit";
import { TASK_NODE_DEFS } from "../../task/nodeRegistry";

function node(id: string, nodeType: string, config: Record<string, unknown>): AuditNode {
  return { id, data: { nodeType, config } };
}

describe("collectVarRefs", () => {
  it("reads refs out of strings, records and clauses", () => {
    expect(collectVarRefs("说明 {{a.text}} 与 {{b.structured}}")).toEqual([
      { ref: "{{a.text}}", nodeId: "a", portId: "text" },
      { ref: "{{b.structured}}", nodeId: "b", portId: "structured" },
    ]);
    expect(collectVarRefs({ authorization: "Bearer {{a.text}}" })).toEqual([
      { ref: "{{a.text}}", nodeId: "a", portId: "text" },
    ]);
    expect(collectVarRefs([{ left: "{{a.text}}", operator: "is", right: "ok" }])).toEqual([
      { ref: "{{a.text}}", nodeId: "a", portId: "text" },
    ]);
  });

  it("ignores braces that are not a nodeId.portId pair", () => {
    expect(collectVarRefs("{{ a.text }} {{noport}} {{.text}}")).toEqual([]);
  });
});

describe("auditGraphVarRefs", () => {
  it("flags a ref whose node was deleted and keeps the raw text", () => {
    const issues = auditGraphVarRefs([
      node("text_input_2", "text_input", { content: "写一篇文章" }),
      node("llm_1", "llm", { prompt: "{{text_input_1.text}}", system_prompt: "" }),
    ]);
    expect([...issues.keys()]).toEqual(["llm_1"]);
    expect(issues.get("llm_1")?.map((ref) => ref.ref)).toEqual(["{{text_input_1.text}}"]);
  });

  it("stays quiet once the ref points at a node that exists", () => {
    const issues = auditGraphVarRefs([
      node("text_input_2", "text_input", { content: "写一篇文章" }),
      node("llm_1", "llm", { prompt: "{{text_input_2.text}}", system_prompt: "" }),
    ]);
    expect(issues.size).toBe(0);
  });

  it("leaves literal braces in non-template fields alone", () => {
    const issues = auditGraphVarRefs([
      node("a", "agent", { prompt: "照着 {{ghost.text}} 举例" }),
      node("c", "code", { language: "python", code: "print('{{ghost.text}}')" }),
      node("n", "notify", { title: "{{ghost.text}}", body: "" }),
    ]);
    expect(issues.size).toBe(0);
  });

  it("checks loop break conditions against its own subgraph", () => {
    const loopConfig = (left: string) => ({
      break_conditions: [{ left, operator: "contains", right: "done" }],
      subgraph: { nodes: [{ id: "child_llm" }], edges: [] },
    });
    const outer = node("outer_text", "text_input", { content: "x" });

    expect(
      auditGraphVarRefs([outer, node("loop", "loop", loopConfig("{{child_llm.text}}"))]).size,
    ).toBe(0);
    // 跳出条件用子图 outputs 判，父图的节点在那里取不到。
    expect(
      auditGraphVarRefs([outer, node("loop", "loop", loopConfig("{{outer_text.text}}"))]).get(
        "loop",
      ),
    ).toHaveLength(1);
  });
});

describe("withVarRefIssues", () => {
  it("only rebuilds the nodes that have something to report", () => {
    const healthy = [
      node("text_input_2", "text_input", { content: "x" }),
      node("llm_1", "llm", { prompt: "{{text_input_2.text}}", system_prompt: "" }),
    ];
    expect(withVarRefIssues(healthy)).toBe(healthy);

    const broken = [
      node("text_input_2", "text_input", { content: "x" }),
      node("llm_1", "llm", { prompt: "{{text_input_1.text}}", system_prompt: "" }),
    ];
    const derived = withVarRefIssues(broken);
    expect(derived[0]).toBe(broken[0]);
    expect(derived[1].data.configIssues).toEqual(["{{text_input_1.text}}"]);
    expect(broken[1].data.configIssues).toBeUndefined();
  });
});

describe("TEMPLATED_CONFIG_FIELDS", () => {
  it("names fields that actually exist on the node spec", () => {
    for (const [nodeType, fields] of Object.entries(TEMPLATED_CONFIG_FIELDS)) {
      const spec = TASK_NODE_DEFS.find((candidate) => candidate.type === nodeType);
      expect(spec, nodeType).toBeDefined();
      for (const field of fields) {
        expect(Object.keys(spec!.configFields), `${nodeType}.${field}`).toContain(field);
      }
    }
  });
});
