/**
 * definition 分段兜底剥离。正常情况下段的 `content` 就是界面原文、不含分段；远端渠道或旧数据的
 * `content` 可能夹带整段 head / body / foot，这里只留 body 正文。工具结果末尾追加的那一段只存在于
 * metadata（导出的白名单投影已丢弃），不会出现在 `content`，不用剥。
 *
 * 转义规则见 `python/app/agent/prompts/definition.py` 的 `escape_definition_tags`：body 里只有
 * 分段标签开头的 `<` 被换成 `&lt;`，取出 body 后还原。
 */
import {
  DEFINITION_BODY_TAG,
  DEFINITION_ESCAPED_LT,
  DEFINITION_FOOT_TAG,
  DEFINITION_HEAD_TAG,
} from "../../../entities/chat/definitionTags";

const TAG_FAMILY_PREFIX = `${DEFINITION_HEAD_TAG.split("-", 1)[0]}-`;

function blockRe(tag: string, flags: string): RegExp {
  return new RegExp(`^<${tag}>\\n([\\s\\S]*?)\\n<\\/${tag}>$`, flags);
}

const BODY_RE = blockRe(DEFINITION_BODY_TAG, "m");
const STRIPPED_BLOCK_RES = [DEFINITION_HEAD_TAG, DEFINITION_FOOT_TAG].map((tag) =>
  blockRe(tag, "gm"),
);
const ESCAPED_OPENER_RE = new RegExp(
  `${DEFINITION_ESCAPED_LT}(\\s*\\/?\\s*${TAG_FAMILY_PREFIX})`,
  "gi",
);

/** 还原 definition.py 对分段标签开头 `<` 的转义。 */
export function unescapeDefinitionTags(text: string): string {
  return text.replace(ESCAPED_OPENER_RE, "<$1");
}

/**
 * 有 body 块时只取 body（并还原转义）；否则删掉整块的 head / foot，其余原样返回。
 * 不含分段的正文逐字不变。
 */
export function stripDefinitionBlocks(text: string): string {
  const body = BODY_RE.exec(text);
  if (body) return unescapeDefinitionTags(body[1]);
  let out = text;
  for (const re of STRIPPED_BLOCK_RES) out = out.replace(re, "");
  return out === text ? text : out.trim();
}
