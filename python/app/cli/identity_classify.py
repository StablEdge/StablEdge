"""带本人身份 CLI 的命令判定（宿主 ``cli/identity_rules.rs`` + ``identity_judge.rs`` 的逐行镜像）。

两边共用 ``src-tauri/src/cli/identity_rules_vectors.json`` 这组向量。判定口径（宁可误拦）：
任何一个词的程序名 / 包名命中条目即算命中；子命令前缀在开头且旗标齐全 → denied；同样的前缀在别处
→ write；命中写前缀 / HTTP 写参数 / 写动词 / 换身份变量 → write；其余 → read。
"""

from __future__ import annotations

import re
from typing import Any

from app.cli.identity_rules import cli_entries, remote_mcp_entry

VERDICT_NONE = "none"
VERDICT_READ = "read"
VERDICT_WRITE = "write"
VERDICT_DENIED = "denied"
_ORDER = {VERDICT_NONE: 0, VERDICT_READ: 1, VERDICT_WRITE: 2, VERDICT_DENIED: 3}

_PROGRAM_SUFFIXES = (".exe", ".cmd", ".bat", ".ps1", ".com", ".js")
_SEGMENT_SPLIT = re.compile(r"[;|&\n\r]")
_TOKEN_TRIM = "()[]{}$`;,<>\"'"
_RAW_SPLIT = re.compile(r"[\s;&|()<>{}`,=$\"']")
_QUOTES = "\"'"
_NESTED_DEPTH_MAX = 3
_FLAG_PREFIX = "-"
_LONG_FLAG_PREFIX = "--"
_FLAG_VALUE_SEPARATOR = "="
_SHORTCUT_PREFIX = "+"
_VERB_SEPARATOR = "-"
_PATH_SEPARATOR = "/"
_PACKAGE_VERSION_SEPARATOR = "@"
_HTTP_METHODS = ("GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE")
_SHORT_FLAG_LEN = 2


def worst(a: str, b: str) -> str:
    return a if _ORDER[a] >= _ORDER[b] else b


def normalize_program(word: str) -> str:
    base = re.split(r"[/\\]", word)[-1].lower()
    for suffix in _PROGRAM_SUFFIXES:
        if base.endswith(suffix):
            return base[: -len(suffix)]
    return base


def _is_package_word(lower: str, package: str) -> bool:
    rest = lower[len(package) :] if lower.startswith(package) else None
    return lower == package or (rest is not None and rest.startswith(_PACKAGE_VERSION_SEPARATOR))


def entry_for_word(word: str, aliases: dict[str, str] | None = None) -> dict[str, Any] | None:
    """``aliases``：登记名（小写）→ 规则条目 id。"""
    cleaned = word.strip(_TOKEN_TRIM)
    if not cleaned:
        return None
    lower, program = cleaned.lower(), normalize_program(cleaned)
    for entry in cli_entries():
        if program in entry["programs"] or any(_is_package_word(lower, p) for p in entry["packages"]):
            return entry
    entry_id = (aliases or {}).get(program)
    return next((entry for entry in cli_entries() if entry["id"] == entry_id), None) if entry_id else None


def _quoted_words(segment: str) -> list[str] | None:
    words: list[str] = []
    current, quote, has_word = "", None, False
    for ch in segment:
        if quote is not None:
            if ch == quote:
                quote = None
            else:
                current += ch
        elif ch in _QUOTES:
            quote, has_word = ch, True
        elif ch.isspace():
            if has_word:
                words.append(current)
                current, has_word = "", False
        else:
            current += ch
            has_word = True
    if quote is not None:
        return None
    if has_word:
        words.append(current)
    return words


def _split_words(segment: str) -> list[str]:
    words = _quoted_words(segment)
    if words is not None:
        return words
    return [w for w in (word.replace('"', "").replace("'", "") for word in segment.split()) if w]


def classify(command: str, aliases: dict[str, str] | None = None) -> str:
    """判一条 shell 命令；返回 ``VERDICT_*``。"""
    structured = _classify_depth(command, command, aliases, 0)
    if structured != VERDICT_NONE:
        return structured
    raw_hit = any(entry_for_word(token, aliases) for token in _RAW_SPLIT.split(command))
    return VERDICT_WRITE if raw_hit else VERDICT_NONE


def _classify_depth(command: str, root: str, aliases: dict[str, str] | None, depth: int) -> str:
    verdict = VERDICT_NONE
    for segment in _SEGMENT_SPLIT.split(command):
        words = _split_words(segment)
        for index, word in enumerate(words):
            if depth < _NESTED_DEPTH_MAX and any(ch.isspace() for ch in word):
                verdict = worst(verdict, _classify_depth(word, root, aliases, depth + 1))
                continue
            entry = entry_for_word(word, aliases)
            if entry is not None:
                verdict = worst(verdict, judge(entry, words[index + 1 :], root))
    return verdict


# ---- 命中后的判定（identity_judge.rs） ----


def _flatten(args: list[str]) -> list[str]:
    tokens = (token.strip(_TOKEN_TRIM) for word in args for token in word.split())
    return [token for token in tokens if token]


def _is_short_flag(flag: str) -> bool:
    return len(flag) == _SHORT_FLAG_LEN and flag.startswith(_FLAG_PREFIX) and not flag.startswith(_LONG_FLAG_PREFIX)


def _glued_value(token: str, flag: str) -> str | None:
    if token.startswith(flag) and token[len(flag) :].startswith(_FLAG_VALUE_SEPARATOR):
        return token[len(flag) + 1 :]
    if _is_short_flag(flag) and not token.startswith(_LONG_FLAG_PREFIX) and len(token) > _SHORT_FLAG_LEN:
        return token[len(flag) :] if token.startswith(flag) else None
    return None


def _names_flag(token: str, flag: str, glued: bool) -> bool:
    if token == flag or (token.startswith(flag) and token[len(flag) :].startswith(_FLAG_VALUE_SEPARATOR)):
        return True
    return glued and _glued_value(token, flag) is not None


def _has_flag(words: list[str], flags: list[str], glued: bool) -> bool:
    return any(_names_flag(word, flag, glued) for word in words for flag in flags)


def _starts_with(positionals: list[str], prefix: list[str]) -> bool:
    return len(positionals) >= len(prefix) and positionals[: len(prefix)] == prefix


def _find_run(positionals: list[str], prefix: list[str]) -> int | None:
    if not prefix:
        return 0
    for at in range(len(positionals) - len(prefix) + 1):
        if positionals[at : at + len(prefix)] == prefix:
            return at
    return None


def _is_read_method(api: dict[str, Any], value: str) -> bool:
    return any(method.lower() == value.lower() for method in api["read_methods"])


def _http_api_writes(api: dict[str, Any], after: list[str], tokens: list[str]) -> bool:
    for index, token in enumerate(tokens):
        for flag in api["method_flags"]:
            value = _glued_value(token, flag)
            if value is not None:
                if not _is_read_method(api, value):
                    return True
            elif token == flag:
                following = tokens[index + 1] if index + 1 < len(tokens) else None
                if following is None or following.startswith(_FLAG_PREFIX) or not _is_read_method(api, following):
                    return True
        for flag in [*api["body_flags"], *api.get("identity_flags", [])]:
            if _names_flag(token, flag, True):
                return True
    if api.get("method_positional"):
        method = after[0].upper() if after else None
        if method not in _HTTP_METHODS or not _is_read_method(api, method):
            return True
    keyword = str(api.get("graphql_write_keyword") or "").lower()
    endpoints = [endpoint.lower() for endpoint in api.get("graphql_endpoints", [])]
    graphql = any(token == ep or token.endswith(f"{_PATH_SEPARATOR}{ep}") for token in after for ep in endpoints)
    return graphql and bool(keyword) and any(keyword in token.lower() for token in tokens)


def _is_write_verb(entry: dict[str, Any], token: str) -> bool:
    bare = token.lstrip(_SHORTCUT_PREFIX)
    head = bare.split(_VERB_SEPARATOR)[0]
    return any(verb in (bare, head) for verb in entry["write_verbs"])


def judge(entry: dict[str, Any], args: list[str], root: str) -> str:
    tokens = _flatten(args)
    positionals = [token.lower() for token in tokens if not token.startswith(_FLAG_PREFIX)]
    verdict = VERDICT_READ
    for rule in entry["denied"]:
        prefix = [token.lower() for token in rule.get("prefix", [])]
        with_flags = rule.get("with_flags", [])
        if not prefix and not with_flags:
            continue
        strict = not with_flags or _has_flag(args, with_flags, False)
        loose = not with_flags or _has_flag(tokens, with_flags, False)
        if _starts_with(positionals, prefix) and strict:
            return VERDICT_DENIED
        if _find_run(positionals, prefix) is not None and loose:
            verdict = VERDICT_WRITE
    if verdict == VERDICT_WRITE:
        return verdict
    for rule in entry["write"]:
        prefix = [token.lower() for token in rule.get("prefix", [])]
        at = _find_run(positionals, prefix)
        if at is None:
            continue
        with_flags = rule.get("with_flags", [])
        if with_flags and not _has_flag(tokens, with_flags, True):
            continue
        api = rule.get("http_api")
        if api is None or _http_api_writes(api, positionals[at + len(prefix) :], tokens):
            return VERDICT_WRITE
    if any(_is_write_verb(entry, token) for token in positionals):
        return VERDICT_WRITE
    upper = root.upper()
    if any(name.upper() in upper for name in entry["identity_env"]):
        return VERDICT_WRITE
    return VERDICT_READ


# ---- 远程 MCP 工具（identity_rules.rs 的 mcp_tool_verdict） ----


def mcp_tool_verdict(entry_id: str, tool: str) -> str:
    """``denied_tools`` → denied，``write_tools`` → write，其余 → read；不是带身份的远程 MCP 条目 → none。

    工具名不分大小写；写工具的确认卡还没接（P2b 的 catalog_id 落地后接）。
    """
    entry = remote_mcp_entry(entry_id)
    if entry is None:
        return VERDICT_NONE
    lowered = tool.lower()
    if any(rule["tool"].lower() == lowered for rule in entry.get("denied_tools", [])):
        return VERDICT_DENIED
    if any(rule["tool"].lower() == lowered for rule in entry.get("write_tools", [])):
        return VERDICT_WRITE
    return VERDICT_READ
