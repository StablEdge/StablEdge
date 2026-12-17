"""Linux 上发给模型的文字：提示词和工具说明里按 Windows 写的那几处，在这里给出 Linux 的写法。

原文留在各自的文件里一个字不动，非 Linux 平台照旧用原文；这里只放 Linux 的替换文字，以及
「原文哪一行换成哪一行」的对照表。对照表的键是原文的整行：原文改了措辞而这里没跟上时，Linux 上
原样显示原文（不会出错），`test_linux_wording.py` 会报出是哪一行没对上。

写这些文字依据的事实（改之前先核对是否还成立）：

- 一次性命令和常驻终端在 Linux 上都用 bash：宿主 `routes/shell/oneshot_command.rs`、
  `terminal/types.rs` 的 `default_for_platform`。`shell` 参数在 Linux 上不起作用。
- 内置 Python 的 `bin/` 里有 `python` 和 `pip`，内置 Node 的 `bin/` 里有 `node` / `npm` / `npx`；
  Linux 包不带 git，用系统的 git（安装包把它列为依赖，见 `src-tauri/resources/git/README.md`）。
- 应用数据目录是 `<config_dir>/<产品名>`（宿主 `storage-locator/src/layout.rs`），Linux 上的
  `config_dir` 是 `$XDG_CONFIG_HOME`，没设时是 `~/.config`。应用另外还在两处放自己的东西，目录名
  同样以产品名开头：本机数据目录 `$XDG_DATA_HOME`（没设时 `~/.local/share`）下的 `<产品名>`
  （宿主 `storage/data_root.rs` 的 `local_app_dir`，Skill 运行快照在里面）；缓存目录
  `$XDG_CACHE_HOME`（没设时 `~/.cache`）下的 `StablEdge`（宿主 `ai_runtime/install.rs` 的
  `short_uv_cache_dir`）。这三处之下还有按应用标识符命名的目录（主窗口的网页视图数据、更新包暂存；宿主
  `app_lifecycle/setup.rs` 的 `register_app_identifier_dirs` 列的那几个）。标识符是打包配置里的，
  sidecar 不知道，所以给模型的话里只说「按应用标识符命名的目录」，不写目录名。
- Agent 后台浏览器在 Linux 上被反爬验证页拦住时只计数，不会换成真实窗口重开：宿主
  `agent_browser/edge/flavor.rs` 里 Chrome 的 `offscreen_window` 是 `false`。
- Linux 上用户的网页标签对 Agent 只读（取文字、截图），点击输入等写操作宿主拒绝：宿主
  `agent_browser/user_tab/target.rs` 的 `READONLY_OS`；读的实现在 `agent_browser/webkit_gtk/`，
  隐藏的标签不截图见 `agent_browser/offscreen_capture.rs`。
- 岛形态读用户自己的系统浏览器只有 Windows 有实现（宿主 `agent_browser/system_browser/mod.rs`）。
- 专用 Chrome 窗口只由用户在网页标签工具条上点开，Agent 不读也不操作它
  （`docs/agent-browser-edge-cdp.md` §3.1）。
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence


def replace_lines(text: str, replacements: Mapping[str, str | None]) -> str:
    """把 ``text`` 里与某个键整行相同的行换成对应的值；值为 ``None`` 时去掉这一行。

    没有出现在 ``text`` 里的键不起作用，其余行原样保留。
    """
    kept: list[str] = []
    for line in text.split("\n"):
        if line not in replacements:
            kept.append(line)
            continue
        replacement = replacements[line]
        if replacement is not None:
            kept.append(replacement)
    return "\n".join(kept)


def unmatched_lines(text: str, replacements: Mapping[str, str | None]) -> list[str]:
    """对照表里没能在 ``text`` 中找到整行的键（原文改了措辞、对照表没跟上）。"""
    lines = set(text.split("\n"))
    return [key for key in replacements if key not in lines]


# ── system 里的 <terminal_rules>（原文：agent/prompts/shell_runtime_rules.py 的本机规则）──

#: 原文的 PowerShell / CMD 专属行 → Linux 的说法。没列出的行两个平台通用，沿用原文。
TERMINAL_RULE_LINES: dict[str, str | None] = {
    (
        "- terminal.execute already has bundled Python, Node and Git on its path. "
        "Call python / pip / node / npm / npx / git directly; never search for interpreters or check PATH first."
    ): (
        "- terminal.execute already has the bundled Python and Node and the system Git on its path. "
        "Call python / pip / node / npm / npx / git directly; never search for interpreters or check PATH first."
    ),
    (
        "- On Windows you may pick PowerShell or CMD per command with the shell parameter; "
        "the default is named in the Runtime line. Use the chosen shell's syntax."
    ): "- Commands run in bash: use POSIX shell syntax and leave the shell parameter empty.",
    (
        "- For multi-line Python, write a .py file with text_file and run it with script_path. "
        "A short snippet can go through a single-quoted here-string: @'...'@ | python -."
    ): (
        "- For multi-line Python, write a .py file with text_file and run it with script_path. "
        "A short snippet can go through a quoted heredoc: python - <<'PY' ... PY."
    ),
    # bash 里裸 exit 本来就带上一条命令的退出码，原文这条不适用；换成 bash 上同类的坑：管道只报最后一段。
    "- In PowerShell, pass a native tool's failure on with exit $LASTEXITCODE; a bare exit means success.": (
        "- A pipeline reports only its last command's exit code; "
        "run set -o pipefail first when an earlier command's failure matters."
    ),
    (
        "- grep / rg / git grep / findstr exit 1 when nothing matches, and --check exits 1 when differences exist; "
        "neither means the tool failed."
    ): (
        "- grep / rg / git grep exit 1 when nothing matches, and --check exits 1 when differences exist; "
        "neither means the tool failed."
    ),
    (
        "- Do not capture long build or install output in a variable ($out = ...); "
        'use mode="persistent" with wait, or Tee-Object to a file.'
    ): (
        "- Do not capture long build or install output in a variable (out=$(...)); "
        'use mode="persistent" with wait, or pipe it through tee to a file.'
    ),
    (
        '- PowerShell does not treat \\" as an escape; use single quotes or a here-string. '
        "Put git grep options before the pattern."
    ): "- Put git grep options before the pattern.",
}


# ── terminal 工具说明（原文：tools/terminal_description.py）──────────────────────

#: 替换原文「Shell choice (Windows)」整段。
TERMINAL_SHELL_SECTION = """\
Shell (Linux):
- Commands run in bash; leave the shell parameter empty and use POSIX shell syntax.
- For a short multi-line Python snippet use a quoted heredoc (python - <<'PY' ... PY), or write a file \
and pass script_path."""

#: 「Process cleanup」一段里去掉 PowerShell 和 CMD 两行，留下 bash 那一行。
PROCESS_CLEANUP_LINES: dict[str, str | None] = {
    (
        "- PowerShell: Get-NetTCPConnection -LocalPort <port> | Select-Object -ExpandProperty OwningProcess, "
        "then Stop-Process -Id <pid>."
    ): None,
    "- CMD: netstat -ano | findstr :<port>, then taskkill /PID <pid> /T /F.": None,
}

#: 替换 execute 的 ``shell`` 参数说明（原文：tools/shell_schema.py 的 ``SHELL_PARAM_DESCRIPTION``）。
SHELL_PARAM_DESCRIPTION = (
    "Not used on Linux: commands run in bash (SSH members use the remote bash/sh). Leave it empty."
)


# ── browser 工具说明（原文：tools/browser_description.py）────────────────────────

#: 替换原文反爬验证页整段：原文说「命中两次后宿主换真实窗口重试」，Linux 上没有这一步。
BROWSER_ANTI_BOT_SECTION = """\
Verification pages ("Just a moment" and similar): wait a few seconds, then read text again. The host does not \
retry in another mode here: a site that keeps blocking you needs a human, so use fetch_page or other sources, \
or tell the user."""

#: 替换原文 target="user" 整段：原文说用户的标签能点击输入、岛形态能读系统浏览器，Linux 上都不行。
BROWSER_USER_TARGET_SECTION = """\
target="user" (no open needed) reads the page the user is looking at in the app's own browser tab, and only \
reads it: text and screenshot work, and the result's surface field is workspace. screenshot needs that tab to \
be on screen; while it is hidden it fails with BROWSER_USER_TAB_HIDDEN, so use text or ask the user to switch \
to the tab. click, type, press_key, js, navigate and scroll cannot act on the user's page on this system: with \
target="user" they fail with BROWSER_USER_TAB_READONLY_SURFACE. Do not retry; open the same URL in your \
background browser and work there. In island mode there is no user page to read on this system, so text and \
screenshot with target="user" fail: ask the user for the URL. The user may also have a separate "dedicated \
Chrome" window, opened from the tab toolbar; you can neither read nor control it, so if the page they mean is \
there, ask them for the URL. login, fill_generated_password, open and tab management never take \
target="user". Default target="agent" is your background browser."""

#: 替换原文登录那段开头两句（到 ``ask again with ask_user.``）：原文说和用户的内嵌浏览器共享、有「询问」档，
#: Linux 上只从当时开着的内嵌网页标签带登录、一个都没开就什么都不带，也没有「询问」档。后半段照原文。
BROWSER_LOGIN_SHARING_LEAD = """\
Login state is shared with the user's in-app web tabs by default: when you open a site, the host copies its \
cookies from an in-app web tab open at that moment and writes them back to that tab at the end of the turn or \
when the session closes, if the tab is still open. If none is open, nothing is carried; the open / navigate \
result says so the first time (LOGIN_SOURCE_TAB_REQUIRED); when the page needs sign-in, ask the user to sign \
in to the site in an in-app web tab, keep it open, then open the page again. There is no "Ask" mode on this \
system."""


# ── system 里的 <browser_rules>（原文：agent/prompts/browser_rules.py）──────────────────

#: 原文里「直接操作用户的标签」「用户接手 / 停止」「只用我的浏览器」「登录」四条 → Linux 的说法。Linux 上用户的
#: 页面只读，没有写操作，也就没有接手、停止和 PAGE_CHANGED；「只用我的浏览器」这项设置在 Linux 界面上不显示、
#: 默认是混合档，用户的页面又只读，这条整行去掉；登录只在有开着的内嵌网页标签时带得上，带不上时照
#: open / navigate 结果里的 LOGIN_SOURCE_TAB_REQUIRED 注意办。没列出的行两个平台通用，沿用原文。键是原文渲染后的整行。
BROWSER_RULE_LINES: dict[str, str | None] = {
    (
        "- When the task needs it, act on the user's in-app browser tab directly "
        '(click / type / press_key / js / navigate / scroll with target="user"); '
        "you do not have to wait for the user to ask. Before anything that submits, pays, sends or deletes "
        "on the user's page, confirm with the user first."
    ): (
        "- The user's page is read-only on this system: "
        'click / type / press_key / js / navigate / scroll with target="user" '
        "fail with BROWSER_USER_TAB_READONLY_SURFACE. "
        "To act on a page, open the same URL in your background browser and work there; "
        "do not retry on the user's page."
    ),
    (
        "- On USER_TOOK_OVER or AGENT_STOPPED_BY_USER, stop acting on that page and ask the user how to continue; "
        "do not retry. "
        'On PAGE_CHANGED, read the page again (text or screenshot with target="user") before the next write.'
    ): None,
    (
        '- If the background browser is disabled ("My browser only" in Island settings), '
        'do not retry or work around it; use target="user", or tell the user where to change the setting.'
    ): None,
    (
        "- The background browser shares the user's login state. "
        "Never invent passwords and never ask the user for one: "
        "use the login and fill_generated_password actions, which go through the vault."
    ): (
        "- The background browser carries the user's sign-in only while an in-app web tab is open; "
        "when the open / navigate result says none was carried (LOGIN_SOURCE_TAB_REQUIRED), follow that note. "
        "Never invent passwords and never ask the user for one: "
        "use the login and fill_generated_password actions, which go through the vault."
    ),
}


# ── secret_env 工具（原文：tools/secret_env_tool.py）────────────────────────────

#: 工具说明里「本机命令怎么引用密钥」那半句的原文写法。变量名是原文举的例子，这里不照抄（任何名字都认），
#: 只认前后文；原文改了措辞认不到时不替换，`test_linux_wording.py` 会报。
SECRET_ENV_LOCAL_REFERENCE = re.compile(
    r"reference it in the command as ``\$env:(?P<name>[A-Z][A-Z0-9_]*)`` \(PowerShell\)"
    r" or ``%(?P=name)%`` \(CMD\);"
)
#: 上面那半句在 Linux 上的写法（`re.sub` 的替换模板，变量名沿用原文的）。
SECRET_ENV_LOCAL_REFERENCE_LINUX = r"reference it in the command as ``$\g<name>`` (bash);"


def secret_env_description(original: str) -> str:
    """把 secret_env 工具说明里本机引用密钥的写法换成 bash 的；其余文字不动。"""
    return SECRET_ENV_LOCAL_REFERENCE.sub(SECRET_ENV_LOCAL_REFERENCE_LINUX, original)


def secret_env_local_reference(names: Sequence[str]) -> str:
    """录入密钥成功后告诉模型「本机命令里怎么引用」的那半句（bash 写法）。"""
    refs = "、".join(f"${name}" for name in names)
    return f"命令里用 {refs}（bash）引用；"


# ── <host_protection> 里的应用数据目录（原文：agent/prompts/core.py 的 SAFETY_GUARD）──

#: 应用在 Linux 上放自己东西的几处：(没设环境变量时的位置, 对应的 XDG 环境变量)。依据见本文件开头。
LINUX_APP_OWN_BASES: tuple[tuple[str, str], ...] = (
    ("~/.config", "$XDG_CONFIG_HOME"),
    ("~/.local/share", "$XDG_DATA_HOME"),
    ("~/.cache", "$XDG_CACHE_HOME"),
)


#: 按应用标识符命名的那几个目录：不写目录名（sidecar 不知道标识符），只说在哪、里面是什么。
LINUX_APP_IDENTIFIER_DIRS = (
    "or the directories named after the app's identifier under the same locations "
    "(web view data and staged update packages are kept there)"
)


def _joined(items: Sequence[str]) -> str:
    """``a, b and c``。"""
    return f"{', '.join(items[:-1])} and {items[-1]}"


def app_data_location(product_name: str) -> str:
    """应用自己的目录在 Linux 上的写法；末尾的 ``*`` 同原文，覆盖各渠道（产品名带后缀）的目录。"""
    defaults = _joined([f"{base}/{product_name}*" for base, _ in LINUX_APP_OWN_BASES])
    variables = _joined([variable for _, variable in LINUX_APP_OWN_BASES])
    return f"{defaults} (or the same names under {variables}), {LINUX_APP_IDENTIFIER_DIRS}"


def host_protection(original: str, windows_location: str, product_name: str) -> str:
    """把 <host_protection> 原文里 Windows 的应用数据目录写法换成 Linux 的；其余文字不动。"""
    return original.replace(windows_location, app_data_location(product_name))
