"""这台机器上 cli_install 能用哪些来源，以及随来源变化的那几句给模型看的文字。

能用哪些来源由宿主决定（``src-tauri/src/cli/install/platform.rs`` 的 ``available_sources``：各平台声明的清单，
再去掉这台机器上没有的），启动 sidecar 时经环境变量 ``STABLEDGE_CLI_INSTALL_SOURCES`` 传进来。sidecar 不自己判断
平台、不探测本机装了什么：

- 变量没有设（单独跑 sidecar、跑测试）：按缺省来源 ``CLI_INSTALL_DEFAULT_SOURCES`` 处理，工具的说明和参数 schema
  就是 :class:`app.tools.cli_install_schema.CliInstallToolInput` 原文；
- 变量是空串：这台机器上不提供 ``cli_install``；
- 其余：只留清单里有的已知来源，顺序固定按 ``CLI_INSTALL_KNOWN_SOURCES``；不认识的名字忽略并记一条日志，不报错
  （宿主比 sidecar 新、多了来源时，其余来源照常可用）。

文字都由「每个来源一段短语」拼出来，不为某个平台单写一份；只对某个来源成立的规则，有这个来源时才写。
本模块不 import langchain / pydantic。
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping, Sequence

from app.cli.install_constants import (
    CLI_INSTALL_DEFAULT_SOURCES,
    CLI_INSTALL_KNOWN_SOURCES,
    CLI_INSTALL_SOURCES_ENV,
    CLI_INSTALL_SOURCES_SEPARATOR,
    SOURCE_NPM,
    SOURCE_PIP,
    SOURCE_SYSTEM,
    SOURCE_WINGET,
)

logger = logging.getLogger(__name__)

#: 工具说明里每个来源的写法。
_DESCRIPTION_PHRASES: dict[str, str] = {
    SOURCE_WINGET: "winget",
    SOURCE_NPM: "npm (global, or register an npx on-demand CLI)",
    SOURCE_PIP: "pip",
    SOURCE_SYSTEM: "the system package manager (source='system')",
}
#: 一句话用途里每个来源的叫法；没列的直接用来源名。
_SUMMARY_NAMES: dict[str, str] = {SOURCE_SYSTEM: "the system package manager"}
#: ``package`` 参数说明里每个来源的包名例子。
_PACKAGE_EXAMPLES: dict[str, str] = {
    SOURCE_WINGET: "'GitHub.cli' (winget)",
    SOURCE_NPM: "'typescript' or '@scope/tool@1.2.3' (npm)",
    SOURCE_PIP: "'httpie' (pip)",
    SOURCE_SYSTEM: "'ripgrep' (system)",
}
#: 有 npm 来源时才说的 npx 包名规则。
_NPX_PACKAGE_RULE = " For npm_mode='npx' it must be '<package>@<x.y.z>'."
#: 有系统包管理器来源时才说的包名规则。
_SYSTEM_PACKAGE_RULE = " For source='system' it must be one plain package name, without a version."
#: 有系统包管理器来源时才说的话：管理员密码在电脑上输、开始后不能取消，模型要能提前告诉用户。
_SYSTEM_RULE = (
    " source='system' installs a system package as administrator: after approval the system shows a password "
    "prompt on this computer's screen, so someone has to be at the computer to enter the administrator password, "
    "and the install cannot be cancelled once it has started."
)
_EXAMPLE_SEPARATOR = ", "


def available_sources(environ: Mapping[str, str] | None = None) -> tuple[str, ...]:
    """这台机器上能用的来源；``environ`` 缺省读进程环境变量。"""
    raw = (os.environ if environ is None else environ).get(CLI_INSTALL_SOURCES_ENV)
    if raw is None:
        return CLI_INSTALL_DEFAULT_SOURCES
    given = {part.strip() for part in raw.split(CLI_INSTALL_SOURCES_SEPARATOR)} - {""}
    unknown = sorted(given.difference(CLI_INSTALL_KNOWN_SOURCES))
    if unknown:
        logger.warning("ignoring unknown cli_install sources from the host: %s", unknown)
    return tuple(source for source in CLI_INSTALL_KNOWN_SOURCES if source in given)


def _one_of(items: Sequence[str]) -> str:
    """``a`` / ``a or b`` / ``a, b or c``。"""
    if len(items) <= 1:
        return "".join(items)
    return f"{_EXAMPLE_SEPARATOR.join(items[:-1])} or {items[-1]}"


def tool_description(sources: Sequence[str], system_name: str) -> str:
    """``cli_install`` 的工具说明；``system_name`` 是操作系统名（``platform.system()``），为空时不写。"""
    computer = " ".join(part for part in ("this", system_name, "computer") if part)
    installers = _one_of([_DESCRIPTION_PHRASES[source] for source in sources])
    system_rule = _SYSTEM_RULE if SOURCE_SYSTEM in sources else ""
    return (
        f"Install a command-line tool on {computer} with {installers}, and register it in Abilities › CLI. "
        "Always call action='preview' first with name, source and package; then call action='commit' with the "
        "returned preview_token, which asks the user to approve. Registered CLIs start disabled until the user "
        f"enables them.{system_rule}"
    )


def package_description(sources: Sequence[str]) -> str:
    """``package`` 参数的说明：只举可用来源的例子；npx、系统包管理器的包名规则只在有这个来源时带。"""
    examples = _EXAMPLE_SEPARATOR.join(_PACKAGE_EXAMPLES[source] for source in sources)
    npx_rule = _NPX_PACKAGE_RULE if SOURCE_NPM in sources else ""
    system_rule = _SYSTEM_PACKAGE_RULE if SOURCE_SYSTEM in sources else ""
    return f"For preview: the registry package id, e.g. {examples}.{npx_rule}{system_rule} No paths, URLs or user/repo."


def deferred_summary(sources: Sequence[str]) -> str:
    """延迟工具清单里的一句话用途；没有可用来源时工具本身不提供，这句话按缺省来源写。"""
    listed = list(sources) or list(CLI_INSTALL_DEFAULT_SOURCES)
    names = _one_of([_SUMMARY_NAMES.get(source, source) for source in listed])
    return f"install a CLI with {names} and register it (preview, then commit after user approval)"
