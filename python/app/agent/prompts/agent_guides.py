"""Agent / Complex / 团队管线共用的技能、交付物与 todo 段落（英文定稿，单一来源）。

技能检索与技能编写合成一个 ``<skills>``；office 版本点、产出物登记与 todo 合成一个
``<deliverables>``。各条按工具面独立开合，只有一条也照样成段。
"""

from __future__ import annotations

from app.agent.prompts.skill_prompt_constants import SKILL_SEARCH_HINT

SKILLS_TAG = "skills"
DELIVERABLES_TAG = "deliverables"

SKILL_AUTHORING_SENTENCE = (
    "To create or update a skill, prepare <skill-name>/SKILL.md in the workspace and install it with "
    "skill_install (preview, then commit); never write to the app's private skills directory."
)

ARTIFACT_GUIDE = (
    "- Register each core file the user needs to open (generated, modified or found) with artifact_report. "
    "Skip temporary and intermediate files."
)
OFFICE_VERSION_GUIDE = (
    "- Before and after changing a Word, Excel or PowerPoint file, keep a restorable version with office checkpoint."
)
LITE_TODO_BASE_GUIDE = (
    "- For multi-step work, keep a todo_write checklist. Keep exactly one item in progress while working. "
    "Before the final reply, mark finished items completed and remove canceled ones. Never mark blocked work "
    "completed. Skip the checklist for simple questions and one-step tasks."
)

TODO_TOOL_GUIDE = """\
<granular_todo_guide>
For complex multi-step tasks, create a fine-grained checklist before starting:
- One single, actionable, independently verifiable step per item, written as an imperative.
- Never lump a whole module, feature, phase or chapter into one item; split by file, component, change or output.
- Keep editing, testing and verification as separate items. Development work covers implementation, tests, \
verification and delivery, plus research, migration, docs or cleanup when relevant.
- Each item needs content (e.g. "Fix login state check") and activeForm (e.g. "Fixing login state check").
- Every update resends the full list with stable ids, including pending and completed items.
- Keep exactly one item in_progress while working; mark each item completed immediately when done.
- When all work is finished, all remaining items must be completed. Do not continue work just for the list.
</granular_todo_guide>"""

COMPLEXITY_ROUTING_GUIDE = """\
<complexity_routing_guide>
Assess complexity before starting and ask with ask_user when the approach is open:
- Suggest a plan first for architecture work, multi-module refactors, requests about a plan or design, \
or several viable paths that need the user's decision.
- Suggest todo tracking for clear multi-step implementation ("start", "implement", "fix").
- Just do it (no question) for single steps, pure Q&A and lookups.
Example:
ask_user(
  questions=[
    {"id": "approach", "question": "How should I proceed?",
     "allow_multiple": false, "options": [
       {"label": "Plan first", "description": "Start after you confirm"},
       {"label": "Start now", "description": "Report as I go"}]},
    {"id": "checks", "question": "Which extra checks?",
     "allow_multiple": true, "options": [
       {"label": "Full tests"}, {"label": "Security review"}]}
  ]
)
Every question also shows a free-text box; the user may pick options, write their own answer, or both.
</complexity_routing_guide>"""


def _tagged(tag: str, body: str) -> str:
    return f"<{tag}>\n{body}\n</{tag}>" if body else ""


def skills_block(catalog: str, *, authoring: bool) -> str:
    """*catalog* 是 PromptBuilder 的技能检索句（没有已启用技能时为空）；*authoring* 看 skill_install 与技能目录。"""
    sentences = [catalog.strip()] if catalog and catalog.strip() else []
    if authoring:
        sentences.append(SKILL_AUTHORING_SENTENCE)
    return _tagged(SKILLS_TAG, " ".join(sentences))


__all__ = [
    "ARTIFACT_GUIDE",
    "COMPLEXITY_ROUTING_GUIDE",
    "DELIVERABLES_TAG",
    "LITE_TODO_BASE_GUIDE",
    "OFFICE_VERSION_GUIDE",
    "SKILLS_TAG",
    "SKILL_AUTHORING_SENTENCE",
    "SKILL_SEARCH_HINT",
    "TODO_TOOL_GUIDE",
    "deliverables_block",
    "skills_block",
]


def deliverables_block(*, artifact: bool, office: bool, todo: bool) -> str:
    lines = [
        text
        for flag, text in ((artifact, ARTIFACT_GUIDE), (office, OFFICE_VERSION_GUIDE), (todo, LITE_TODO_BASE_GUIDE))
        if flag
    ]
    return _tagged(DELIVERABLES_TAG, "\n".join(lines))
