import assert from "node:assert/strict";
import test from "node:test";

import {
  importViolations,
  missingExcludes,
  requirementViolations,
} from "./check-me-no-langgraph.mjs";

test("导入语句命中，注释和普通字符串不命中", () => {
  const source = [
    "from langchain_core.messages import HumanMessage",
    "import langgraph.graph as lg",
    "    from langsmith import traceable",
    'mod = importlib.import_module("langchain_core.tools")',
    "# 语义同 langgraph add_messages",
    'METADATA_NODE_KEY = "langgraph_node"',
    "from app.primitives.messages import HumanMessage",
    "import langgraph_sdk",
  ].join("\n");
  const hits = importViolations(source);
  assert.deepEqual(
    hits.map((hit) => Number(hit.split(":")[0])),
    [1, 2, 3, 4, 8],
  );
});

test("依赖清单：包名开头才算，注释不算", () => {
  const text = [
    "langchain-core==1.9.2",
    "langgraph>=1.0",
    "langsmith",
    "# langgraph 已去掉",
    "lark-oapi==1.7.2",
    "uvicorn[standard]",
  ].join("\n");
  assert.deepEqual(requirementViolations(text), [
    "langchain-core==1.9.2",
    "langgraph>=1.0",
    "langsmith",
  ]);
});

test("EXCLUDES 缺项", () => {
  const ok =
    'EXCLUDES = [\n "langchain_core",\n "langchain_protocol",\n "langsmith",\n "langgraph",\n "langgraph_sdk",\n]';
  assert.deepEqual(missingExcludes(ok), []);
  assert.deepEqual(missingExcludes('EXCLUDES = [\n "langgraph",\n]'), [
    "langchain_core",
    "langchain_protocol",
    "langsmith",
    "langgraph_sdk",
  ]);
});
