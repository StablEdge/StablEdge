"""Moonshot 跨流式 / 非流式 parser 共用的 usage 字段别名常量。

Moonshot Chat Completions 在 ``usage.completion_tokens_details.reasoning_tokens``
中报告 K2.6 / K2.5 模型的 thinking tokens；部分代理 / 兼容场景下也会用以下
别名之一回传，本仓库统一标准化到 ``LlmUsage.reasoning_tokens``。

放在独立模块的原因：
  * 流式与非流式 parser 必须共用同一份别名列表，避免双源漂移。
  * 严格遵守 ``LLM工程化规范.md`` 的"零魔法值 / 单一真相源"原则。
"""

REASONING_TOKEN_ALIASES: tuple[str, ...] = (
    "reasoning_tokens",
    "thinking_tokens",
    "thoughts_tokens",
)
