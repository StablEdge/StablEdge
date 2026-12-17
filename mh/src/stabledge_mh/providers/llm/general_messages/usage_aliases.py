"""跨流式 / 非流式 parser 共用的 usage 字段别名常量。

Anthropic 官方 ``Usage`` 不直接报告 thinking tokens（Anthropic《Create a Message》文档
Usage 章节）；但部分上游兼容厂商会把 reasoning / thinking token 用以下别名之一
回传，本仓库统一标准化到 ``LlmUsage.reasoning_tokens``。

放在独立模块的原因：
  * 流式与非流式 parser 必须共用同一份别名列表，避免双源漂移。
  * 严格遵守 ``LLM工程化规范.md`` 的“零魔法值 / 单一真相源”原则。
"""

REASONING_TOKEN_ALIASES: tuple[str, ...] = (
    "reasoning_tokens",
    "thinking_tokens",
    "thoughts_tokens",
)
