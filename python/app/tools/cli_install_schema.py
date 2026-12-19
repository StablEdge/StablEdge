"""``cli_install`` 工具的参数 schema（从 :mod:`app.tools.cli_install` 拆出，只是搬家）。

缺省来源时就是 :class:`CliInstallToolInput`；宿主给的可用来源不同时，:func:`input_model` 只换 ``source`` 的取值和
``package`` 的例子，字段名、顺序、其余说明不变。
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Literal

from pydantic import BaseModel, Field, create_model

from app.cli.install_constants import CLI_INSTALL_DEFAULT_SOURCES
from app.cli.install_sources import package_description

_SOURCE_FIELD = "source"
_PACKAGE_FIELD = "package"
_SOURCE_DESCRIPTION = "For preview: the installer."


class CliInstallToolInput(BaseModel):
    action_name: str = Field(
        description="Short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.",
    )
    action: Literal["preview", "commit"] = Field(
        description="preview first; commit with the returned preview_token (the user is asked to approve on commit).",
    )
    name: str | None = Field(
        default=None,
        description="For preview: the command name to register, e.g. 'gh' or 'tsc' ([A-Za-z0-9][A-Za-z0-9._-]*).",
    )
    source: Literal["winget", "npm", "pip"] | None = Field(default=None, description=_SOURCE_DESCRIPTION)
    package: str | None = Field(default=None, description=package_description(CLI_INSTALL_DEFAULT_SOURCES))
    npm_mode: Literal["global", "npx"] | None = Field(
        default=None,
        description="Only for source='npm': 'global' (default) installs globally; 'npx' registers an on-demand npx CLI.",
    )
    preview_token: str | None = Field(default=None, description="One-time token returned by preview, used by commit.")


def input_model(sources: Sequence[str]) -> type[BaseModel]:
    """参数 schema：来源就是缺省那几种时是 :class:`CliInstallToolInput` 本身；否则字段名、顺序、其余说明都不变，
    只把 ``source`` 的取值和 ``package`` 的例子换成可用来源的。"""
    if tuple(sources) == CLI_INSTALL_DEFAULT_SOURCES:
        return CliInstallToolInput
    original = CliInstallToolInput.model_fields
    fields: dict[str, Any] = {name: (info.annotation, info) for name, info in original.items()}
    fields[_SOURCE_FIELD] = (Literal[tuple(sources)] | None, Field(default=None, description=_SOURCE_DESCRIPTION))
    fields[_PACKAGE_FIELD] = (str | None, Field(default=None, description=package_description(sources)))
    return create_model(CliInstallToolInput.__name__, **fields)
