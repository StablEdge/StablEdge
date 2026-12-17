"""技能展示元数据（`agents/stabledge.yaml` / `agents/openai.yaml`）的常量。

展示元数据只影响技能列表与技能卡的名字、简介和图标；它是**可选**的，任何缺失或
格式错误都只记一条警告并回退，不能影响技能的安装、加载与校验。
"""

from __future__ import annotations

SKILL_AGENTS_DIR = "agents"
STABLEDGE_YAML_NAME = "stabledge.yaml"
OPENAI_YAML_NAME = "openai.yaml"

# yaml 顶层键
META_KEY_INTERFACE = "interface"
META_KEY_I18N = "i18n"

# 展示字段
FIELD_DISPLAY_NAME = "display_name"
FIELD_SHORT_DESCRIPTION = "short_description"
FIELD_DEFAULT_PROMPT = "default_prompt"
FIELD_ICON = "icon"
FIELD_ICON_DARK = "icon_dark"
PRESENTATION_TEXT_FIELDS = (FIELD_DISPLAY_NAME, FIELD_SHORT_DESCRIPTION, FIELD_DEFAULT_PROMPT)
PRESENTATION_ICON_FIELDS = (FIELD_ICON, FIELD_ICON_DARK)

# openai.yaml 里的图标字段：小图优先，大图兜底。
OPENAI_ICON_FIELDS = ("icon_small", "icon_large")

# 文本字段长度上限：超长截断（展示用，不拒绝）。
PRESENTATION_TEXT_MAX_CHARS = {
    FIELD_DISPLAY_NAME: 80,
    FIELD_SHORT_DESCRIPTION: 240,
    FIELD_DEFAULT_PROMPT: 2000,
}

# 元数据文件与图标大小上限：防止技能目录里塞超大文件拖慢列表接口。
PRESENTATION_YAML_MAX_BYTES = 64 * 1024
ICON_MAX_BYTES = 128 * 1024
# 进程内解析缓存条数上限（键含 dir_hash，内容变了自然失效）。
PRESENTATION_CACHE_MAX_ENTRIES = 512

ICON_EXT_SVG = ".svg"
ICON_EXT_PNG = ".png"
ICON_MIME_BY_EXT = {
    ICON_EXT_SVG: "image/svg+xml",
    ICON_EXT_PNG: "image/png",
}
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
DATA_URI_TEMPLATE = "data:{mime};base64,{payload}"

# 语言标签（BCP 47 的宽松子集），用于过滤前端传来的 locale 参数。
LOCALE_TAG_PATTERN = r"^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$"
LOCALE_SEPARATOR = "-"

# 展示名来源：前端与测试据此判断回退到了哪一层。
DISPLAY_SOURCE_STABLEDGE = "stabledge"
DISPLAY_SOURCE_OPENAI = "openai"
DISPLAY_SOURCE_FRONTMATTER = "frontmatter"

# 内置 skill-creator 的 SKILL.md 以 OpenAI 上游为基线逐字节钉住；StablEdge 的补充
# 要求只能放在这对标记之间（整块唯一、只增不改），测试剥掉后须还原上游原文。
SKILL_CREATOR_PATCH_BEGIN = "<!-- stabledge:begin -->"
SKILL_CREATOR_PATCH_END = "<!-- stabledge:end -->"

# 日志码：展示元数据不可用（只告警，不进诊断、不阻断）。
SKILL_PRESENTATION_INVALID = "SKILL_PRESENTATION_INVALID"
SKILL_ICON_REJECTED = "SKILL_ICON_REJECTED"
