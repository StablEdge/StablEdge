"""Prompt constants for skill discovery."""

#: 有已启用技能时 ``<skills>`` 里的检索句；标签由 ``agent_guides.skills_block`` 统一包。
SKILL_SEARCH_HINT = (
    'For specialised workflows, search the installed skills with skill(action="search") and load a matching '
    "one before acting; never guess a skill's instructions."
)

#: 路径激活技能的标题句（head 的 skills 键）。
PATH_SKILLS_INTRO = "Paths touched this turn activated these skills; load them when needed:"
#: 技能推荐工具的说明：system 的 <tool_permission_hint> 与 head 的 skills 键共用。
RECOMMENDED_TOOLS_SENTENCE = "The current skill recommends these tools: {tools}."
OTHER_TOOLS_SENTENCE = "Other tools need user confirmation and may pause execution; prefer the recommended tools."


def skill_load_line(name: str, argument: str) -> str:
    """一条路径激活技能的加载提示；*argument* 是已编码好的 skill_name 字面量。"""
    return f'- {name}: call skill(action="load", skill_name={argument}, action_name=...) for its instructions.'
