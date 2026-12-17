"""DeepSeek 跨流式 / 非流式 parser 共用的 usage 字段别名常量。

DeepSeek Chat Completions 在 ``usage.completion_tokens_details.reasoning_tokens``
中报告思考模式下的 reasoning tokens（``docs/Completions/1.Thinking Mode.md``
非流式与流式样例）；部分代理 / 兼容场景下会用以下别名之一回传，本仓库统一
标准化到 ``LlmUsage.reasoning_tokens``。

KV Cache 相关字段名（``prompt_cache_hit_tokens`` / ``prompt_cache_miss_tokens``，
DeepSeek《KV Cache》文档）作为 DeepSeek 专属顶层 usage 键，在
``completions_to_messages_converter`` 中单独写入 ``LlmUsage.cache_read_input_tokens``
与 ``LlmResult.metadata`` 双通道。

放在独立模块的原因：
  * 流式与非流式 parser 必须共用同一份别名列表，避免双源漂移。
  * 严格遵守 ``LLM工程化规范.md`` §1.2 的"零魔法值 / 单一真相源"原则。
"""

REASONING_TOKEN_ALIASES: tuple[str, ...] = (
    "reasoning_tokens",
    "thinking_tokens",
    "thoughts_tokens",
)

# DeepSeek KV Cache usage 键（DeepSeek《KV Cache》文档 "Checking
# Cache Hit Status" 章节明确字段名）。这两个字段是 DeepSeek 专属，不会出现在
# 标准 OpenAI usage 体里；parser 读取后映射到 metadata 与 LlmUsage 双通道。
DEEPSEEK_USAGE_KEY_PROMPT_CACHE_HIT_TOKENS = "prompt_cache_hit_tokens"
DEEPSEEK_USAGE_KEY_PROMPT_CACHE_MISS_TOKENS = "prompt_cache_miss_tokens"
