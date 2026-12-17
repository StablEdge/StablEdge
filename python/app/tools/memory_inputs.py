"""memory 工具的入参模型：按 action 区分的联合类型，平铺暴露给模型。

model-hub 会把各分支的参数拍平成一份顶层 schema，所以同名参数（如 ``scope``）在各分支的
描述必须一致；各 action 实际接受哪些参数见 ``MEMORY_ACTION_FIELDS``，参数报错时列给模型。
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, RootModel, model_validator

from app.tools.memory_constants import (
    MEMORY_DEEP_MAX_CHARS,
    MEMORY_EXPERIENCE_MAX_CHARS,
    MEMORY_KIND_REQUIRED_MESSAGE,
    MEMORY_LONG_TERM_SCOPES,
    MEMORY_SCOPE_DESCRIPTION,
    MEMORY_SCOPES,
    MEMORY_TITLE_MAX_CHARS,
)
from app.tools.memory_schema_constants import MEMORY_REVISION_DESCRIPTION


class _MemoryAction(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _scope_field(**kwargs: Any) -> Any:
    # 类型保持 str：非法值走 _arun 的友好提示，而不是抛校验异常；enum 只用于引导模型。
    return Field(description=MEMORY_SCOPE_DESCRIPTION, json_schema_extra={"enum": list(MEMORY_SCOPES)}, **kwargs)


def _optional_scope_field() -> Any:
    # get / update / forget 按编号定位条目，scope 可缺省；传了由工具层核对条目实际范围。
    return _scope_field(default=None)


def _revision_field() -> Any:
    # schema 上可缺省：缺了由工具层报 MEMORY_REVISION_REQUIRED 并附当前修订号，模型可直接重试。
    return Field(default=None, ge=1, description=MEMORY_REVISION_DESCRIPTION)


class MemoryReadInput(_MemoryAction):
    action: Literal["read"]
    scope: str = _scope_field()


MemoryKindName = Literal["deep", "experience"]

_KIND_DESCRIPTION = (
    f"deep: a durable fact or constraint injected into every conversation, one sentence, "
    f"at most {MEMORY_DEEP_MAX_CHARS} characters. experience: a lesson or method from a task, "
    f"listed only by title and fetched on demand, at most {MEMORY_EXPERIENCE_MAX_CHARS} characters. "
    "When unsure, use experience. Required for user and project scope; ignored for thread scope."
)
_TITLE_DESCRIPTION = f"Searchable title, at most {MEMORY_TITLE_MAX_CHARS} characters. Required for experience memory."


_MEMORY_ID_DESCRIPTION = "Full memory id, or the 8-character short id shown in the catalog."


class MemorySearchInput(_MemoryAction):
    action: Literal["search"]
    scope: str = _scope_field()
    query: str
    limit: int = 10
    tags: list[str] | None = None
    kind: MemoryKindName | None = Field(default=None, description="Optionally restrict hits to one kind.")


class MemoryGetInput(_MemoryAction):
    action: Literal["get"]
    memory_id: str = Field(description=_MEMORY_ID_DESCRIPTION)
    scope: str | None = _optional_scope_field()


class MemoryAppendInput(_MemoryAction):
    action: Literal["append"]
    scope: str = _scope_field()
    # thread 范围不分种类（传了忽略），故 schema 上可缺省；长期记忆范围由下面的校验要求必填。
    kind: MemoryKindName | None = Field(default=None, description=_KIND_DESCRIPTION)
    title: str | None = Field(default=None, description=_TITLE_DESCRIPTION)
    # 与 update 同名用 text：工具列表里各动作参数平铺在一起，两个名字模型常互相写错；
    # 旧名 note 仍接受，兼容历史对话里已有的调用与确认卡。
    text: str = Field(validation_alias=AliasChoices("text", "note"))
    tags: list[str] | None = None

    @model_validator(mode="after")
    def _long_term_needs_kind(self) -> MemoryAppendInput:
        if self.kind is None and self.scope in MEMORY_LONG_TERM_SCOPES:
            raise ValueError(MEMORY_KIND_REQUIRED_MESSAGE)
        return self


class MemoryUpdateInput(_MemoryAction):
    action: Literal["update"]
    memory_id: str = Field(description=_MEMORY_ID_DESCRIPTION)
    text: str
    expected_revision: int | None = _revision_field()
    scope: str | None = _optional_scope_field()
    tags: list[str] | None = None
    kind: MemoryKindName | None = Field(
        default=None, description="Change the kind (promote/demote); omit to keep it. Demoting needs a title."
    )
    title: str | None = Field(default=None, description="New title; omit to keep it.")


class MemoryForgetInput(_MemoryAction):
    action: Literal["forget"]
    memory_id: str = Field(description=_MEMORY_ID_DESCRIPTION)
    expected_revision: int | None = _revision_field()
    scope: str | None = _optional_scope_field()


_ACTION_MODELS: tuple[type[_MemoryAction], ...] = (
    MemoryReadInput,
    MemorySearchInput,
    MemoryGetInput,
    MemoryAppendInput,
    MemoryUpdateInput,
    MemoryForgetInput,
)

MemoryActionInput = Annotated[
    MemoryReadInput | MemorySearchInput | MemoryGetInput | MemoryAppendInput | MemoryUpdateInput | MemoryForgetInput,
    Field(discriminator="action"),
]


def _action_name(model: type[BaseModel]) -> str:
    annotation = model.model_fields["action"].annotation
    return str(getattr(annotation, "__args__", ("",))[0])


#: 各 action 接受的参数（不含 action），直接取自各分支模型，参数报错时列给模型看。
MEMORY_ACTION_FIELDS: dict[str, tuple[str, ...]] = {
    _action_name(model): tuple(name for name in model.model_fields if name != "action") for model in _ACTION_MODELS
}


class MemoryInput(RootModel[MemoryActionInput]):
    """Top-level discriminated union exposed to the model."""
