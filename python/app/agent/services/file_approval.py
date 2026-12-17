"""Agent 执行安全确认的工具判定（SEC5 对齐）。

通用门禁是 ``agent_safety_confirmation_enabled``（设置页「Agent 执行安全确认」
开关）：开启时，写盘、技能、插件、Office 写操作与代码执行类 shell 命令在执行
**前**经 HITL 确认；关闭时这些通用确认直接执行。长期记忆写入是独立例外，在
有人值守模式始终逐次确认。判定入口是
``requires_agent_safety_confirmation``，由 `tool_confirm.confirm_before_run` 调用。

为什么只对 ``file_create`` / ``file_modify`` 渲染交互式 diff：这两类工具的参数
足以让前端还原"修改后全文"（create=``content``，modify=``old_text``→``new_text``
或 ``edits`` 多段文本替换），形成可视 diff；删除/移动/复制已不再作为专用工具暴露，统一由
``shell_execute`` 走命令级确认卡。

shell 写盘命令也在门禁内（如 `python -c "open(...,'w')"`、`echo x > f`、
`Set-Content`），否则模型可以绕开 file_create / file_modify 的审批边界。该路径
无文本 diff 可还原，走**通用**确认卡（不带 ``kind="file_edit"``），用户在卡片里
看到待执行命令后确认/拒绝。

本模块**不依赖** `app.config` / langchain，仅声明常量与纯判定，便于单测与被
路由 / 节点共同引用而不引入 import 环。
"""

from __future__ import annotations

import re
from pathlib import Path

from app.agent.services.knowledge_approval import KNOWLEDGE_APPROVAL_SESSION_KEY
from app.agent.services.memory_approval import MEMORY_APPROVAL_SESSION_KEY
from app.agent.services.memory_write_protocol import is_memory_write
from app.agent.services.tool_protocol import (
    MEMORY_TOOL,
    OFFICE_TOOL,
    TEXT_FILE_TOOL,
    is_browser_login_sharing_toggle,
    is_integration_commit,
    is_knowledge_write,
    is_office_write,
    is_terminal_execute,
    is_text_file_write,
)
from app.cli.install_constants import CLI_INSTALL_TOOL_NAME
from app.ipc.constants import AGENT_SSE_EVENT_SKILL_INSTALL_APPROVAL
from app.knowledge.constants import KNOWLEDGE_TOOL_NAME
from app.mcp.install_constants import MCP_INSTALL_TOOL_NAME
from app.mcp.naming import is_mcp_tool_name
from app.office_docx.review_ops import docx_call_requires_approval
from app.plugins.pack_constants import PLUGIN_PACK_TOOL_NAME
from app.skills.constants import (
    SKILL_INSTALL_ACTION_COMMIT,
    SKILL_INSTALL_TOOL_NAME,
)
from app.tools.cicd_constants import CICD_TOOL_NAME, CICD_WRITE_ACTIONS
from app.tools.conversation_constants import CONVERSATION_CREATE_APPROVAL_KIND, is_conversation_create
from app.tools.creative_image_constants import CREATIVE_IMAGE_TOOL_NAME
from app.tools.media_transcribe_constants import TRANSCRIBE_MEDIA_TOOL_NAME
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME
from app.tools.theme_constants import THEME_PACK_TOOL_NAME

# 产生可 diff 预览、纳入写前审批的写工具。
DIFF_FILE_TOOLS: frozenset[str] = frozenset({TEXT_FILE_TOOL})
OFFICE_DIFF_EXCLUDED_EXTENSIONS: frozenset[str] = frozenset({".pptx", ".docx", ".xlsx"})

ACTION_NAME_FIELD = "action_name"
ACTION_NAME_MAX_CJK_CHARS = 15
ACTION_NAME_MAX_ENGLISH_WORDS = 10

# 安全确认门禁下需要确认的代码执行类命令。只匹配命令入口，避免把任意 shell
# 查询都拦住；git/npm/node/python 等内置运行时属于会执行代码或改变仓库状态的高风险入口。
_CODE_EXEC_COMMAND_RE = re.compile(
    r"""
    ^\s*
    (?:
        (?:uv\s+run\s+)?(?:python|python3|py)\b
        |(?:node|npm|npx|pnpm|yarn|bun|deno)\b
        |git\b
        |(?:pytest|ruff|mypy|pyright|pip|pip3)\b
        |(?:cargo|go|rustc|tsc|vite|vitest|eslint|prettier|madge)\b
    )
    """,
    re.IGNORECASE | re.VERBOSE,
)

# 视为"会写盘"的命令特征（启发式）。宁可多问不可漏放：误报只多一次确认，
# 漏报则绕过审批边界。
# 同时覆盖两类：(a) 经 `python -c`/`node -e` 内联的脚本写盘代码；
# (b) shell 自身的重定向 / 写文件 cmdlet / 文件操作命令。
# open() 的 mode 匹配要求整个引号串仅由 mode 字符组成（如 "w"/"wb"/"a+"/"r+"），
# 普通路径串含 '.'/'/' 等字符不会误中。
_COMMAND_WRITE_PATTERNS: tuple[re.Pattern[str], ...] = (
    # 内联脚本写盘（python/node 等通过 shell 执行）。
    re.compile(r"""\bopen\s*\(.{0,200}?['"][rwaxb+]*[wax+][rwaxb+]*['"]""", re.DOTALL),
    re.compile(r"\.save\s*\("),
    re.compile(r"\.write_text\s*\("),
    re.compile(r"\.write_bytes\s*\("),
    re.compile(r"\.to_csv\s*\("),
    re.compile(r"\.to_excel\s*\("),
    re.compile(r"\.savefig\s*\("),
    re.compile(r"\bshutil\.(?:copy2?|copyfile|copytree|move)\s*\("),
    re.compile(r"\bos\.(?:remove|rename|replace|unlink|makedirs|mkdir)\s*\("),
    re.compile(r"\bfs\.(?:writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|unlink|unlinkSync)\s*\("),
    # shell 重定向与写文件 / 文件操作命令（PowerShell + POSIX）。
    re.compile(r">>?\s*[^\s|&>]+"),
    re.compile(r"\b(?:Out-File|Set-Content|Add-Content|New-Item|Remove-Item|Move-Item|Copy-Item)\b", re.IGNORECASE),
    re.compile(r"\b(?:rm|mv|cp|tee|truncate|mkdir|touch|del|erase|rmdir)\b"),
)

# `tool_permission_request` 事件的类型标记；与前端 `streamTool` 约定一致：
# 命中 file_edit 时前端把审批渲染为编辑器内的 Monaco diff 预览。
FILE_EDIT_KIND = "file_edit"
AGENT_SAFETY_KIND = "agent_safety"
AGENT_SAFETY_TIMEOUT_SECONDS = 120

# 「本次始终允许」的记账口径：同一类确认共用一个键。
#
# 记账键原先就是工具名，于是同一轮对话里写个文档要为 `file_create`、`file_modify`、
# `office_docx` 各点一次「本次始终允许」——在用户看来这是同一件事（改工作区里的
# 文件）被拆成了好几次询问。这些工具都只写文件、不执行代码，风险同档，因此合并记账。
#
# 命令执行 / 技能安装 / 插件调用不并入：一次放行「改文件」不该顺带放行任意代码执行。
_FILE_WRITE_TOOLS: frozenset[str] = DIFF_FILE_TOOLS | frozenset(
    {
        OFFICE_TOOL,
        # 历史审批/未完成调用兼容；这些旧名不再进入模型 schema。
        "file_create",
        "file_modify",
        "office_pptx",
        "office_docx",
    }
)
SESSION_APPROVAL_FAMILIES: dict[str, str] = {tool: FILE_EDIT_KIND for tool in _FILE_WRITE_TOOLS}
SESSION_APPROVAL_FAMILIES.update(
    {
        MEMORY_TOOL: MEMORY_APPROVAL_SESSION_KEY,
        "memory_append": MEMORY_APPROVAL_SESSION_KEY,
        "memory_update": MEMORY_APPROVAL_SESSION_KEY,
        "memory_forget": MEMORY_APPROVAL_SESSION_KEY,
        # 知识库只有 update / rename 会弹卡，且始终单次确认；单独记账，不并入文件编辑。
        KNOWLEDGE_TOOL_NAME: KNOWLEDGE_APPROVAL_SESSION_KEY,
    }
)

# 「本轮全部允许」的例外：这两类会把**外部代码**引进本机（装技能落盘可执行内容、
# 插件 worker 直接跑插件进程），风险档次高于"改工作区文件 / 跑一条命令"。放行它们
# 必须是用户对着具体内容单独点头，不能被一次总放行顺带买断。
TURN_WIDE_EXCLUDED_SESSION_KEYS: frozenset[str] = frozenset(
    {
        CREATIVE_IMAGE_TOOL_NAME,
        SKILL_INSTALL_TOOL_NAME,
        MCP_INSTALL_TOOL_NAME,
        CLI_INSTALL_TOOL_NAME,
        PLUGIN_WORKER_TOOL_NAME,
        PLUGIN_PACK_TOOL_NAME,
    }
)


def session_approval_key(tool_name: str) -> str:
    """该工具的「本次始终允许」记账键；未归类的工具按自身工具名单独记账。"""
    return SESSION_APPROVAL_FAMILIES.get(tool_name, tool_name)


def allows_turn_wide(session_key: str) -> bool:
    """该记账类别能否被「本轮全部允许」覆盖。"""
    # MCP 工具是外部代码（MCP 设计 §10.5）：「本轮全部允许」不覆盖。
    return session_key not in TURN_WIDE_EXCLUDED_SESSION_KEYS and not is_mcp_tool_name(session_key)


def is_office_document_path(path: str) -> bool:
    """Office 二进制文档不进入文本 diff。"""
    return Path(path).suffix.lower() in OFFICE_DIFF_EXCLUDED_EXTENSIONS


def command_writes_files(command: str) -> bool:
    """启发式判断一条 shell 命令是否包含写盘操作。"""
    if not command:
        return False
    return any(pattern.search(command) for pattern in _COMMAND_WRITE_PATTERNS)


def command_runs_code(command: str) -> bool:
    """启发式判断 shell 命令是否属于代码执行 / 包管理 / Git 类高风险入口。"""
    if not command:
        return False
    return _CODE_EXEC_COMMAND_RE.search(command) is not None


def requires_agent_safety_confirmation(
    tool_name: str,
    tool_input: dict,
    enabled: bool,
) -> bool:
    """该工具调用是否需要 Agent 执行安全确认。默认开启，关闭后不弹确认。"""
    # 长期记忆会影响后续 Prompt；有人值守写入始终逐次确认，不受通用开关关闭影响。
    if is_memory_write(tool_name, tool_input):
        return True
    # 云端知识库整篇替换 / 改名会覆盖他人可见的内容，同样不受开关影响（接入方案 §4.3）。
    if is_knowledge_write(tool_name, tool_input):
        return True
    # 登录态共享决定用户 Cookie 是否对 agent 浏览器可见，属于隐私边界，始终逐次确认。
    if is_browser_login_sharing_toggle(tool_name, tool_input):
        return True
    if not enabled:
        return False
    if is_text_file_write(tool_name, tool_input):
        return True
    if tool_name == "skill":
        return True
    if tool_name == SKILL_INSTALL_TOOL_NAME:
        return str(tool_input.get("action") or "") == SKILL_INSTALL_ACTION_COMMIT
    if tool_name == PLUGIN_WORKSPACE_TOOL_NAME:
        # attach_file/attach_image 把用户磁盘上的文件复制进插件私有存储，属于数据流出，
        # 和 invoke_action 同档需要用户点头。
        return str(tool_input.get("action") or "") in {
            "open",
            "invoke_action",
            "attach_file",
            "attach_image",
        }
    # theme_pack 只往用户给的路径写一个 .sdt（不导入、不签名、不跑外部代码），按写文件同档确认，
    # 可被「本轮全部允许」覆盖；theme_inspect_current / theme_open_preview 不改任何东西，不弹卡。
    if tool_name in {PLUGIN_WORKER_TOOL_NAME, PLUGIN_PACK_TOOL_NAME, THEME_PACK_TOOL_NAME, CREATIVE_IMAGE_TOOL_NAME}:
        return True
    if tool_name == TRANSCRIBE_MEDIA_TOOL_NAME:
        # 把本机录音 / 视频的声音上传到识别服务（数据流出、可能计费），并可能写工作区文件。
        return True
    if tool_name == CICD_TOOL_NAME:
        # 手动运行 / 重跑 / 取消改变云端状态（可能计费），下载产物写本机下载目录。
        return str(tool_input.get("action") or "") in CICD_WRITE_ACTIONS
    if is_office_write(tool_name, tool_input):
        # docx 高风险 op 由工具内的单次审批卡负责（宿主票据核销），这里不再先弹一张可「本次始终允许」的通用卡。
        return not docx_call_requires_approval(tool_name, tool_input)
    if is_terminal_execute(tool_name, tool_input):
        # script_path 总是用解释器跑一个脚本，与 command 里的 `python x.py` 同档。
        if str(tool_input.get("script_path") or "").strip():
            return True
        command = str(tool_input.get("command") or "")
        return command_runs_code(command) or command_writes_files(command)
    return False


def validate_action_name_for_confirmation(tool_name: str, tool_input: dict) -> str:
    """返回空串表示 action_name 合法；非 file 工具缺失/过长时返回给 Agent 的错误说明。"""
    # plugin_worker schema 没有 action_name；确认卡标题由 worker_id/method
    # 生成，不能要求模型传入 schema 不接受的字段。
    if (
        is_text_file_write(tool_name, tool_input)
        or is_memory_write(tool_name, tool_input)
        or is_knowledge_write(tool_name, tool_input)
        or is_browser_login_sharing_toggle(tool_name, tool_input)
        # subagent_tool / conversation(action="create") 没有 action_name；
        # 确认卡标题由 special_approval 给出。
        or is_integration_commit(tool_name, tool_input)
        or is_conversation_create(tool_name, tool_input)
        or tool_name == PLUGIN_WORKER_TOOL_NAME
    ):
        return ""
    action_name = str(tool_input.get(ACTION_NAME_FIELD) or "").strip()
    if not action_name:
        return (
            f"{tool_name} 需要提供 {ACTION_NAME_FIELD} 作为确认卡展示名，"
            f"请用 15 个中文或 {ACTION_NAME_MAX_ENGLISH_WORDS} 个英文单词以内描述本次工具用途。"
        )
    cjk_chars = re.findall(r"[\u4e00-\u9fff]", action_name)
    english_words = re.findall(r"[A-Za-z0-9][A-Za-z0-9_-]*", action_name)
    if len(cjk_chars) > ACTION_NAME_MAX_CJK_CHARS:
        return f"{ACTION_NAME_FIELD} 过长：中文最多 {ACTION_NAME_MAX_CJK_CHARS} 个字。"
    if len(english_words) > ACTION_NAME_MAX_ENGLISH_WORDS:
        return f"{ACTION_NAME_FIELD} 过长：英文最多 {ACTION_NAME_MAX_ENGLISH_WORDS} 个单词。"
    return ""


def build_agent_safety_event_extra(
    tool_name: str,
    tool_input: dict | None = None,
) -> dict[str, str | int]:
    """安全确认事件附加字段。file_edit 保持 diff UI，其它走通用安全卡。"""
    path = str((tool_input or {}).get("path") or "")
    use_diff = is_text_file_write(tool_name, tool_input) and not is_office_document_path(path)
    if use_diff:
        kind = FILE_EDIT_KIND
    elif tool_name == SKILL_INSTALL_TOOL_NAME:
        kind = AGENT_SSE_EVENT_SKILL_INSTALL_APPROVAL
    elif is_conversation_create(tool_name, tool_input):
        # 新建对话有专门的确认卡正文（标题 + 完整任务），标题与文案由前端按 kind 选。
        kind = CONVERSATION_CREATE_APPROVAL_KIND
    else:
        kind = AGENT_SAFETY_KIND
    return {"kind": kind, "timeout_seconds": AGENT_SAFETY_TIMEOUT_SECONDS}
