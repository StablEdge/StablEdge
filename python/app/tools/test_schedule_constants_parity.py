"""对话定时常量与宿主真相源一致：`task_sched/thread/{constants,vocab,codes,routes}.rs` 逐项读源码对拍。"""

from __future__ import annotations

import re
import typing
from pathlib import Path

from app.agent.services import unattended_policy
from app.security_proxy import routes
from app.tools import schedule_constants as sc

_ROOT = Path(__file__).resolve().parents[3]
_HOST = _ROOT / "src-tauri/src/task_sched/thread"
_INT_CONST = re.compile(r"^pub const (\w+): \w+ = (\d+);$", re.MULTILINE)
_STR_CONST = re.compile(r'^pub(?:\(crate\))? const (\w+): &str = "([^"]*)";$', re.MULTILINE)
_ALL_BLOCK = re.compile(r"pub const ALL: &\[&str\] = &\[(.*?)\];", re.DOTALL)

MIRRORED_INTS = (
    "THREAD_SCHEDULE_MAX_PER_THREAD",
    "THREAD_SCHEDULE_MAX_PER_USER",
    "THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS",
    "THREAD_SCHEDULE_MIN_INTERVAL_MINUTES",
    "THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES",
    "THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS",
    "THREAD_SCHEDULE_PROMPT_MAX_CHARS",
    "THREAD_SCHEDULE_TITLE_MAX_CHARS",
    "THREAD_SCHEDULE_NEXT_RUNS_COUNT",
    "THREAD_SCHEDULE_YEARS_HINT_MIN_YEARS",
)
MIRRORED_VOCAB = (
    "TARGET_ORIGIN_THREAD",
    "TARGET_NEW_THREAD",
    "PROFILE_READ_ONLY",
    "PROFILE_WORKSPACE_WRITE",
    "PROFILE_FULL",
    "LIST_SCOPE_THREAD",
    "LIST_SCOPE_ALL",
    "RULE_KIND_ONCE",
)
ROUTE_PAIRS = (
    ("ROUTE_SCHEDULE_PREVIEW", "_ROUTE_SCHEDULE_PREVIEW"),
    ("ROUTE_SCHEDULE_CREATE", "_ROUTE_SCHEDULE_CREATE"),
    ("ROUTE_SCHEDULE_LIST", "_ROUTE_SCHEDULE_LIST"),
    ("ROUTE_SCHEDULE_DELETE", "_ROUTE_SCHEDULE_DELETE"),
)


def _source(name: str) -> str:
    return (_HOST / name).read_text(encoding="utf-8")


def test_limits_match_host_constants() -> None:
    host = {name: int(value) for name, value in _INT_CONST.findall(_source("constants.rs"))}
    for name in MIRRORED_INTS:
        assert getattr(sc, name) == host[name], name


def test_vocabulary_matches_host() -> None:
    host = dict(_STR_CONST.findall(_source("vocab.rs")))
    for name in MIRRORED_VOCAB:
        assert getattr(sc, name) == host[name], name
    assert sc.TARGETS == (host["TARGET_ORIGIN_THREAD"], host["TARGET_NEW_THREAD"])
    assert sc.PROFILES == (host["PROFILE_READ_ONLY"], host["PROFILE_WORKSPACE_WRITE"], host["PROFILE_FULL"])


def test_literal_types_match_tuples() -> None:
    assert typing.get_args(sc.TargetName) == sc.TARGETS
    assert typing.get_args(sc.ProfileName) == sc.PROFILES
    assert typing.get_args(sc.ListScope) == (sc.LIST_SCOPE_THREAD, sc.LIST_SCOPE_ALL)


def test_profiles_match_unattended_policy() -> None:
    assert frozenset(sc.PROFILES) == unattended_policy.VALID_UNATTENDED_PROFILES
    assert sc.PROFILE_DEFAULT == unattended_policy.UNATTENDED_PROFILE_READ_ONLY


def test_error_codes_match_host_all() -> None:
    source = _source("codes.rs")
    declared = dict(_STR_CONST.findall(source))
    match = _ALL_BLOCK.search(source)
    assert match is not None
    host_all = {declared[name.strip()] for name in match.group(1).split(",") if name.strip()}
    mirrored = set(sc.HOST_SCHEDULE_ERROR_CODES) | {unattended_policy.UNATTENDED_HARD_EXCEPTION_BLOCKED}
    assert mirrored == host_all
    assert len(sc.HOST_SCHEDULE_ERROR_CODES) == len(set(sc.HOST_SCHEDULE_ERROR_CODES))
    for code in sc.HOST_SCHEDULE_ERROR_CODES:
        assert getattr(sc, code) == code


def test_sidecar_only_code_is_documented_and_not_on_host() -> None:
    assert sc.SCHEDULE_GATEWAY_FAILED not in sc.HOST_SCHEDULE_ERROR_CODES
    docs = (_ROOT / "docs/error-codes.md").read_text(encoding="utf-8")
    for code in (*sc.HOST_SCHEDULE_ERROR_CODES, sc.SCHEDULE_GATEWAY_FAILED):
        assert code in docs, code


def test_routes_match_host() -> None:
    host = dict(_STR_CONST.findall(_source("routes.rs")))
    for host_name, sidecar_name in ROUTE_PAIRS:
        assert getattr(routes, sidecar_name) == host[host_name], host_name


def test_when_kinds_match_host_enum() -> None:
    source = _source("types.rs")
    match = re.search(r"pub enum ScheduleWhen \{(.*?)\}", source, re.DOTALL)
    assert match is not None
    variants = re.findall(r"^\s*(\w+)\(", match.group(1), re.MULTILINE)
    snake = tuple(re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower() for name in variants)
    assert snake == sc.WHEN_KINDS
