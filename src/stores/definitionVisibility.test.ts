import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { sourceTreeReader } from "../test/sourceTree";

/**
 * 主方案 §9：界面只显示 segment 的 `content`；`modelContent`（发给模型的全文）与
 * `<definition-reminder>` 只能在历史组装、发送路径、`streamDefinition` 和类型定义里出现，
 * 否则 head / reminder 会泄漏到卡片或复制内容里。新增读取点必须先登记到这里并写明理由。
 */
const SOURCE_ROOT = resolve("src");
const GENERATED_DIR = "generated/";
const SOURCE_FILE = /\.tsx?$/;
const TEST_FILE = /\.test\.tsx?$/;

// 按标识符边界、区分大小写匹配：Monaco 的 `onDidChangeModelContent` 等同名片段不算。
const GUARDED_TOKENS: readonly { name: string; pattern: RegExp }[] = [
  { name: "modelContent", pattern: /(?<![A-Za-z0-9_$])modelContent(?![A-Za-z0-9_$])/ },
  { name: "definition-reminder", pattern: /definition-reminder/i },
];

const ALLOWED_FILES: Readonly<Record<string, string>> = {
  "entities/chat/historyTypes.ts": "类型定义：history segment metadata 字段声明",
  "entities/chat/sendTypes.ts": "类型定义：send 选项字段声明",
  "platform/agentSseEvents.ts": "类型定义：SSE 帧载荷",
  "stores/historyAssembly.ts": "历史组装：拼回模型可见正文",
  "stores/historyAssistantTurn.ts": "历史组装（助手轮）：工具结果的 reminder 与 model_content",
  "stores/chatActions/sendActions.ts": "发送路径：长文本外置后的模型版本",
  "stores/chatActions/longTextOffload.ts": "发送路径：生成长文本的模型版本",
  "stores/streamHandlers/streamDefinition.ts": "流处理：把 model_content / reminder 写进 metadata",
  "entities/chat/userSteer.ts":
    "插话契约：解析 user_steer_applied 帧的 model_content，写进插话用户段 metadata 供下一轮回放",
  "stores/streamHandlers/streamUserSteer.ts":
    "流处理（插话）：把 model_content 写进插话用户段 metadata，historyAssembly 回放给模型",
};

const readSources = sourceTreeReader(
  SOURCE_ROOT,
  (name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name),
);

type Hit = { path: string; token: string };

async function guardedHits(): Promise<Hit[]> {
  const hits: Hit[] = [];
  for (const { relPath: path, text: source } of await readSources()) {
    if (path.startsWith(GENERATED_DIR)) continue;
    for (const { name, pattern } of GUARDED_TOKENS) {
      if (pattern.test(source)) hits.push({ path, token: name });
    }
  }
  return hits;
}

describe("Definition 模型可见内容只在允许的模块里读取", () => {
  it("清单外的文件不得引用 modelContent / definition-reminder", async () => {
    const violations = (await guardedHits()).filter(({ path }) => !(path in ALLOWED_FILES));
    expect(
      violations,
      "界面层只能显示 content；确需读取请走 historyAssembly / 发送路径，或在 ALLOWED_FILES 登记理由",
    ).toEqual([]);
  });

  it("允许清单里的每一项都仍在使用，避免清单过期放宽守护", async () => {
    const used = new Set((await guardedHits()).map(({ path }) => path));
    const stale = Object.keys(ALLOWED_FILES).filter((path) => !used.has(path));
    expect(stale).toEqual([]);
  });

  it("标识符边界匹配不把同名片段算作引用", () => {
    const [modelContent] = GUARDED_TOKENS;
    expect(modelContent.pattern.test("editor.onDidChangeModelContent(() => {})")).toBe(false);
    expect(modelContent.pattern.test("segment.metadata?.modelContent")).toBe(true);
    expect(modelContent.pattern.test("const { modelContent: _x } = meta")).toBe(true);
  });
});
