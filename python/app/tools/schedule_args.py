"""`schedule_create` 入参的本地校验与指纹：确认门（出卡前）与工具本体（登记前）共用一份。

宿主还会完整再校验一次；这里先拦下明显越界的参数（与宿主 `service::create` 同口径、同错误码），
免得让用户批一张注定失败的卡。`when` 只查形态（恰好一个已知键），字段细节交给宿主 preview。

指纹绑定「用户在卡上看到并批准的」标题、prompt、规则与时区：工具执行时重算，对不上就不登记。
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.tools.schedule_constants import (
    PROFILE_DEFAULT,
    PROFILES,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_RULE_INVALID,
    TARGET_ORIGIN_THREAD,
    TARGETS,
    THREAD_SCHEDULE_PROMPT_MAX_CHARS,
    THREAD_SCHEDULE_TITLE_MAX_CHARS,
    WHEN_KINDS,
)

ARG_TITLE = "title"
ARG_PROMPT = "prompt"
ARG_WHEN = "when"
ARG_TIMEZONE = "timezone"
ARG_TARGET = "target"
ARG_PROFILE = "permission_profile"


class ScheduleArgsError(Exception):
    """校验失败：`code` 取宿主同名错误码。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class ScheduleCreateArgs:
    """校验后的 `schedule_create` 入参；`profile_suggested` 为假表示模型没给、用了默认档。"""

    title: str
    prompt: str
    when: dict[str, Any]
    timezone: str | None
    target: str
    permission_profile: str
    profile_suggested: bool

    def fingerprint(self) -> str:
        """用户批准的那份内容（标题 / prompt / 规则 / 时区）的 sha256。"""
        canonical = json.dumps(
            [self.title, self.prompt, self.when, self.timezone],
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    def host_payload(self, *, target: str, permission_profile: str) -> dict[str, Any]:
        """`/secure/schedule/create` 请求体（不含身份字段，`unattended` 由调用方显式给 False）。"""
        payload: dict[str, Any] = {
            ARG_TITLE: self.title,
            ARG_PROMPT: self.prompt,
            ARG_WHEN: self.when,
            ARG_TARGET: target,
            ARG_PROFILE: permission_profile,
        }
        if self.timezone:
            payload[ARG_TIMEZONE] = self.timezone
        return payload


def _bounded_text(field: str, value: Any, limit: int) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if not text:
        raise ScheduleArgsError(SCHEDULE_ARGUMENT_INVALID, f"{field} must not be empty")
    if len(text) > limit:
        raise ScheduleArgsError(SCHEDULE_ARGUMENT_INVALID, f"{field} exceeds {limit} characters")
    return text


def _one_of(field: str, value: Any, allowed: tuple[str, ...]) -> str:
    if value not in allowed:
        raise ScheduleArgsError(SCHEDULE_ARGUMENT_INVALID, f"{field} must be one of {list(allowed)}")
    return str(value)


def _when(value: Any) -> dict[str, Any]:
    if not isinstance(value, Mapping) or len(value) != 1 or next(iter(value)) not in WHEN_KINDS:
        raise ScheduleArgsError(SCHEDULE_RULE_INVALID, f"when must be an object with exactly one of {list(WHEN_KINDS)}")
    return dict(value)


def _timezone(value: Any) -> str | None:
    if value is None:
        return None
    text = value.strip() if isinstance(value, str) else ""
    if not text:
        raise ScheduleArgsError(SCHEDULE_RULE_INVALID, "timezone must be an IANA name such as Asia/Shanghai")
    return text


def parse_create_args(raw: Mapping[str, Any]) -> ScheduleCreateArgs:
    """校验模型给的参数；不合规抛 `ScheduleArgsError`。"""
    suggested = raw.get(ARG_PROFILE)
    return ScheduleCreateArgs(
        title=_bounded_text(ARG_TITLE, raw.get(ARG_TITLE), THREAD_SCHEDULE_TITLE_MAX_CHARS),
        prompt=_bounded_text(ARG_PROMPT, raw.get(ARG_PROMPT), THREAD_SCHEDULE_PROMPT_MAX_CHARS),
        when=_when(raw.get(ARG_WHEN)),
        timezone=_timezone(raw.get(ARG_TIMEZONE)),
        target=_one_of(ARG_TARGET, raw.get(ARG_TARGET) or TARGET_ORIGIN_THREAD, TARGETS),
        permission_profile=PROFILE_DEFAULT if suggested is None else _one_of(ARG_PROFILE, suggested, PROFILES),
        profile_suggested=suggested is not None,
    )
