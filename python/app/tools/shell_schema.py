"""terminal 工具的入参模型与常量：按 action 区分的顶层联合，生成发给模型的 schema。"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel, model_validator

from app import linux_wording
from app.host_platform import is_linux

SHELL_EXECUTE_MAX_TIMEOUT_SECONDS = 3600
SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS = 60
SHELL_WAIT_DEFAULT_TIMEOUT_SECONDS = 30
WAIT_UNTIL_OUTPUT = "output"
WAIT_UNTIL_COMMAND_DONE = "command_done"

MODE_ONESHOT = "oneshot"
MODE_PERSISTENT = "persistent"

#: terminal 的 action 取值（与下面各 Input 的 ``Literal`` 同值），供策略层按名比较。
TERMINAL_ACTION_EXECUTE = "execute"
TERMINAL_ACTION_WAIT = "wait"
TERMINAL_ACTION_READ = "read"
TERMINAL_ACTION_WRITE = "write"
TERMINAL_ACTION_KILL = "kill"

SHELL_POWERSHELL = "power_shell"
SHELL_CMD = "cmd"
VALID_SHELLS = frozenset({SHELL_POWERSHELL, SHELL_CMD})
#: execute 的 shell 参数说明：Windows 上每条命令可自选 PowerShell 或 CMD，不传用默认 shell。
SHELL_PARAM_DESCRIPTION = (
    f'Windows only: "{SHELL_POWERSHELL}" or "{SHELL_CMD}" for this command; omit it to use the default shell '
    "named in the Runtime line. Ignored on macOS / Linux (bash/zsh) and SSH members (remote bash/sh)."
)


def shell_param_description(platform: str | None = None) -> str:
    """``shell`` 参数在 ``platform``（同 ``sys.platform``，不传按本机）上的说明；Linux 上不提 PowerShell / CMD。"""
    return linux_wording.SHELL_PARAM_DESCRIPTION if is_linux(platform) else SHELL_PARAM_DESCRIPTION


class _TerminalAction(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TerminalExecuteInput(_TerminalAction):
    action: Literal["execute"]
    command: str = Field(default="", description="Command to run; use either this or script_path.")
    script_path: str = Field(
        default="",
        description=(
            "Script file to run (.py / .js / .mjs / .cjs / .sh); use either this or command. Path rules are the same as text_file. "
            "Write long scripts, or scripts with complex quoting or escaping, to a file with text_file first and run it from here; local execution only."
        ),
    )
    action_name: str
    timeout: int = SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS
    mode: str = MODE_ONESHOT
    shell: str = Field(default="", description=shell_param_description())
    working_directory: str = ""
    secret_env: list[str] = Field(
        default_factory=list,
        description=(
            "Names of secret environment variables to inject into this command (check available names with secret_env(action='list') first). "
            "Values go only into the child process and show as ***NAME*** in output; local and SSH remote oneshot only, not persistent."
        ),
    )
    secret_group: list[str] = Field(
        default_factory=list,
        description=(
            "Names of secret variable groups (shown by secret_env(action='list')); every member is injected as if listed in secret_env. "
            "Group names are case-insensitive; an unknown group fails with SECRET_ENV_GROUP_NOT_FOUND."
        ),
    )

    @model_validator(mode="after")
    def _one_source(self) -> TerminalExecuteInput:
        if bool(self.command.strip()) == bool(self.script_path.strip()):
            raise ValueError("execute 需要 command 或 script_path 二选一")
        return self


class TerminalWaitInput(_TerminalAction):
    action: Literal["wait"]
    shell_id: str
    timeout: int | None = Field(
        default=None,
        description="Max wait in seconds, up to 3600. Foreground default 30; with background=true default 3600 (a safety cap; you are notified when it is reached).",
    )
    pattern: str = Field(
        default="",
        description=(
            'Return when this text appears in the output. Plain-text match: no regex, and `|` does not mean "or". '
            "Searches only new output after the last read position. Also returns at once when the command has finished and the prompt is back."
        ),
    )
    from_cursor: int = -1
    until: Literal["output", "command_done"] = Field(
        default=WAIT_UNTIL_OUTPUT,
        description=(
            "output (default): return on new output or a pattern match. "
            "command_done: return only when the current command finishes, with its exit code; if pattern is also given, a match returns too (whichever comes first)."
        ),
    )
    background: bool = Field(
        default=False,
        description=(
            "true: do not block; return at once. When the condition is met (command finished / pattern matched / timeout cap reached) the result is delivered to you automatically; "
            "meanwhile you can do other work or end this turn, and the user can stop it in the UI. "
            "Use it for commands of uncertain duration such as builds, tests, installs and downloads; do not poll with repeated foreground waits. "
            'A stop condition is required: until="command_done" or pattern (CMD / SSH terminals can only use pattern).'
        ),
    )
    action_name: str = Field(
        default="",
        description="With background=true, what you are waiting for: short label shown to the user, "
        "in the user's language, up to 15 Chinese characters or 10 English words.",
    )


class TerminalReadInput(_TerminalAction):
    action: Literal["read"]
    shell_id: str


class TerminalWriteInput(_TerminalAction):
    action: Literal["write"]
    shell_id: str
    input: str
    action_name: str


class TerminalKillInput(_TerminalAction):
    action: Literal["kill"]
    shell_id: str
    # kill 不走确认卡，_shell_kill 也不用它；设为可选，免得模型合并 oneOf 后漏传被校验拒掉。
    action_name: str = ""


TerminalActionInput = Annotated[
    TerminalExecuteInput | TerminalWaitInput | TerminalReadInput | TerminalWriteInput | TerminalKillInput,
    Field(discriminator="action"),
]


class TerminalInput(RootModel[TerminalActionInput]):
    """Top-level discriminated union exposed to the model."""
