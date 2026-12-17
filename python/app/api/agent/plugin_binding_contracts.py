"""插件 Agent 绑定的请求 DTO（自 `contracts` 拆出，wire shape 不变）。

调用方继续从 `app.api.agent.contracts` 导入 `PluginBinding`。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class PluginBinding(BaseModel):
    """宿主签发的当前插件 Agent 绑定；模型不得自行构造或改写。"""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["surface", "activation"] = "surface"
    instance_id: str = Field(min_length=1)
    plugin_id: str = Field(min_length=1)
    plugin_version: str = Field(min_length=1)
    workspace_id: str | None = Field(default=None, min_length=1)
    snapshot_version: int | None = Field(default=None, ge=0)
    skill_name: str = Field(min_length=1)

    @model_validator(mode="after")
    def validate_binding_shape(self) -> PluginBinding:
        if self.kind == "surface":
            if self.workspace_id is None or self.snapshot_version is None:
                raise ValueError("surface binding requires workspace_id and snapshot_version")
        elif (
            self.workspace_id is not None
            or self.snapshot_version is not None
            or self.instance_id != f"activation:{self.plugin_id}"
            or self.skill_name != f"plugin.{self.plugin_id}"
        ):
            raise ValueError("activation binding identity is invalid")
        return self
