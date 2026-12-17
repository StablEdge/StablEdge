/**
 * 签名思考块（`thinking_blocks` 段）的 wire 常量与只读判定。
 *
 * 段内容是 DAB 在 done 帧回传的块数组 JSON，宿主与前端都把它当不透明数据：落库、回放时
 * 原样带回，`data` / `signature` 一个字节都不改。这里只做「读」——判断有没有可展示的明文、
 * 有没有被上游隐藏的思考，不改写块本身。
 *
 * 块的三种形态：
 * - `{type:"thinking", thinking:"…", signature}`：明文思考；
 * - `{type:"thinking", thinking:"" | 缺省, signature}`：仅签名，无可展示内容；
 * - `{type:"redacted_thinking", data, signature?}`：上游加密隐藏，显示「思考已隐藏」占位。
 */

/** 段类型：签名思考块数组（只落库、回放，不直接渲染）。 */
export const THINKING_BLOCKS_SEG_TYPE = "thinking_blocks";
/** 明文 / 仅签名思考块。 */
export const THINKING_BLOCK_TYPE = "thinking";
/** 上游隐藏的思考块：只有不透明 `data`。 */
export const REDACTED_THINKING_BLOCK_TYPE = "redacted_thinking";
/** 渲染 part：本次迭代含被隐藏的思考，显示占位。 */
export const THINKING_REDACTED_PART_TYPE = "thinking_redacted";

const BLOCK_FIELD_TYPE = "type";
const BLOCK_FIELD_THINKING = "thinking";

function blockRecord(block: unknown): Record<string, unknown> | null {
  return block && typeof block === "object" && !Array.isArray(block)
    ? (block as Record<string, unknown>)
    : null;
}

/** `thinking_blocks` 段 content（块数组 JSON）→ 数组；空、坏数据一律当没有。 */
export function parseThinkingBlocks(content: string): unknown[] | undefined {
  if (!content) return undefined;
  try {
    const parsed: unknown = JSON.parse(content);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** 明文思考块里 thinking 文本的拼接；仅签名块与隐藏块不贡献任何文字。 */
export function thinkingTextFromBlocks(blocks: unknown[] | undefined): string {
  if (!blocks) return "";
  let text = "";
  for (const block of blocks) {
    const record = blockRecord(block);
    if (!record || record[BLOCK_FIELD_TYPE] !== THINKING_BLOCK_TYPE) continue;
    const thinking = record[BLOCK_FIELD_THINKING];
    if (typeof thinking === "string") text += thinking;
  }
  return text;
}

/** 块数组里有没有被上游隐藏的思考。 */
export function hasRedactedThinking(blocks: unknown[] | undefined): boolean {
  return !!blocks?.some(
    (block) => blockRecord(block)?.[BLOCK_FIELD_TYPE] === REDACTED_THINKING_BLOCK_TYPE,
  );
}
