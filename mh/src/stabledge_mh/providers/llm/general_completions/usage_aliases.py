"""跨流式 / 非流式 parser 共用的 usage 字段别名常量。

OpenAI Chat Completions 官方在 ``usage.completion_tokens_details.reasoning_tokens``
中报告推理 tokens；某些代理 / 兼容厂商会用以下别名之一回传，本仓库统一标准化到
``LlmUsage.reasoning_tokens``。

放在独立模块的原因：
  * 流式与非流式 parser 必须共用同一份别名列表，避免双源漂移。
  * 严格遵守 ``LLM工程化规范.md`` 的"零魔法值 / 单一真相源"原则。

兼容兜底：``field_mapping.py`` 仍 re-export 同名常量，保持外部 import 路径不变。
"""

REASONING_TOKEN_ALIASES: tuple[str, ...] = (
    "reasoning_tokens",
    "thinking_tokens",
    "thoughts_tokens",
)
