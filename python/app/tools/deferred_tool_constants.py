"""延迟工具的元工具名（单一来源）。

周期内新增的工具和常驻延迟的低频工具不在 bind 给模型的工具列表里：模型用
``tool_search`` 取完整定义，用 ``call_deferred_tool(name, arguments)`` 调用。执行层在
最早处把后者解包成真实调用，审批、只读归类、模式守门、工具卡片都按真实工具名处理。
方案见 ``docs/prompt/用户消息Definition分段架构方案.md`` §8.3。
"""

from __future__ import annotations

from app.cli.install_sources import available_sources, deferred_summary

TOOL_SEARCH_TOOL_NAME = "tool_search"
CALL_DEFERRED_TOOL_NAME = "call_deferred_tool"
DEFERRED_META_TOOL_NAMES: frozenset[str] = frozenset({TOOL_SEARCH_TOOL_NAME, CALL_DEFERRED_TOOL_NAME})

#: 常驻延迟的低频工具与它们在 system 静态段里的一句话用途（方案 §8.3）。
#: 周期管线里它们不 bind，经 ``tool_search`` / ``call_deferred_tool`` 使用。
DEFERRED_TOOL_SUMMARIES: dict[str, str] = {
    "office": "read, inspect layout, create and edit DOCX / PPTX; create, list and restore Office versions",
    "skill_install": "install a skill from a local folder, zip, URL or GitHub (preview, then commit after user confirmation)",
    "mcp_install": "add local MCP servers to the user's MCP settings (preview, then commit after user approval)",
    # 能用哪些来源由宿主按平台给出，这句话跟着清单写（见 app.cli.install_sources）。
    "cli_install": deferred_summary(available_sources()),
    "creative_image": "generate images from a prompt and reference images",
    "list_image_model_capabilities": "list image models with capabilities and prices; use it to pick a model first",
    "get_image_model_capability_detail": "full capabilities and caveats of one image model",
    # 以下三项按实测 schema 体积与使用频率选出（合计约 1000 token），见 docs/ability/工具层Token效率改进方案.md。
    "rule_proposal": (
        "the only way to change AGENTS.md / AGENTS.override.md; submits the full text for user approval, revocable"
    ),
    "take_screenshot": "capture the desktop (all monitors by default); only when the user asks or you need to see the screen",
    "plugin_worker": "call Worker / global service methods a bound plugin declares in its skill",
    "secret_env": "list, request and delete secret environment variables for terminal commands; values never reach the model",
    "cicd": (
        "GitHub Actions / GitLab CI for this project: status, failure logs, manual runs, reruns, cancel, artifacts, "
        "background wait"
    ),
    "knowledge": (
        "cloud text knowledge base: browse, keyword search, recall passages by question, read sections and Markdown, "
        "create documents; edits and renames need user confirmation each time; "
        "also cloud drive actions drive_*: browse, search files by name, view metadata, read file text, "
        "download into the workspace; drive writes (new folder, upload, replace, favorite) need user confirmation "
        "each time"
    ),
    # 只有被派了任务的会话才用得上，常驻 bind 浪费 token；消息前缀里会提示用它。
    "issue": (
        "tasks assigned to this conversation: read requirements, report progress, ask, submit for review; "
        "give the review verdict when you are the reviewer; propose a follow-up todo for the user to accept (create); "
        "list the user's work inbox, tasks in progress and hand-backs awaiting review, and accept / decline / "
        "approve / return them through a confirmation card the user clicks"
    ),
    # 只在用户要录音、视频转文字时用；宿主转码识别，只回文本。
    "transcribe_media": (
        "transcribe speech in a workspace audio or video file to text, optionally by speaker, with timestamps, "
        "for a time range, or exported as txt/md/srt/vtt/json; needs speech recognition enabled for the account"
    ),
    # 只在用户要求转发给同事时用；只出确认卡，由用户在卡上发送。
    "share_with_colleague": "forward part of this conversation to colleagues via a confirmation card the user sends",
    # 只在用户要做主题时用（theme-creator skill）；都不改当前主题，导入与应用只能由用户点。
    "theme_inspect_current": "read the active theme manifest and the theme token whitelist with ranges",
    "theme_pack": "pack a theme source folder into a .sdt and check it like import (errors, contrast, dropped items)",
    "theme_open_preview": "open the host theme import dialog for a .sdt so the user can preview and import it",
}

#: ``call_deferred_tool`` 的两个参数名。
DEFERRED_NAME_ARG = "name"
DEFERRED_ARGUMENTS_ARG = "arguments"

#: 解包后的调用上带这个标记；执行时写进工具 run 的 metadata，``tool_start`` 帧据此带
#: ``deferred: true``，只认 ``tool_start`` 的宿主写库据此还原外层调用。
DEFERRED_CALL_KEY = "deferred"
DEFERRED_CALL_METADATA_KEY = "deferred_call"
