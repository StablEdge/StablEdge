"""转发给同事的敏感信息打码规则的 Python 实现（0.4.7 P11 上下文包上传前脱敏用）。

规则数据的真源是同目录 ``share_redaction_rules.json``：TS 端
``src/features/collab/colleague-share/redactionRules.ts`` 直接 import 它；sidecar 打包不一定带上 ``app/`` 里的
``.json``，所以这里照 ``app/cli/identity_rules.py`` 的先例镜像成常量，``test_share_redaction.py`` 逐项核对镜像与
JSON 一致；两边的 ``detect`` / ``mask`` 行为再用 ``share_redaction_vectors.json`` 做契约测试
（``test_share_redaction.py`` 与 ``redaction.contract.test.ts``）。改规则时 JSON 和这里一起改。

- 检测顺序：密钥 → 身份证 → 银行卡 → 手机号；先命中的区间不再被后面的规则重复计入。
- 正则按 ASCII 语义（``re.ASCII``），与 JS 正则的 ``\\d`` / ``\\b`` 一致。
- 下标是 Python 字符串下标（码点）；TS 是 UTF-16 下标，只在非 BMP 字符前后不同，向量里不放这类字符。
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# ── 镜像 share_redaction_rules.json（键名见右侧注释）──
KIND_PHONE = "phone"  # kinds.phone
KIND_ID_CARD = "idCard"  # kinds.id_card
KIND_BANK_CARD = "bankCard"  # kinds.bank_card
KIND_SECRET = "secret"  # kinds.secret
MASK_CHAR = "*"  # mask_char
SECRET_MASK = "[REDACTED]"  # secret_mask
MASK_KEEP: dict[str, dict[str, int]] = {  # mask_keep
    KIND_PHONE: {"head": 3, "tail": 4},
    KIND_ID_CARD: {"head": 6, "tail": 4},
    KIND_BANK_CARD: {"head": 4, "tail": 4},
}
PHONE_SOURCE = r"(?<![0-9A-Za-z])(?:\+?86[- ]?)?1[3-9]\d{9}(?![0-9A-Za-z])"  # phone_re
ID_CARD_SOURCE = r"(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])"  # id_card_re
BANK_CARD_SOURCE = r"(?<![0-9A-Za-z])\d(?:[ -]?\d){12,18}(?![0-9A-Za-z])"  # bank_card_re
BANK_CARD_SEPARATOR_SOURCE = r"[ -]"  # bank_card_separator_re
BANK_CARD_MIN_DIGITS = 13  # bank_card_min_digits
BANK_CARD_MAX_DIGITS = 19  # bank_card_max_digits
SECRET_SOURCES: tuple[str, ...] = (  # secret_res
    r"-----BEGIN [A-Z0-9 ]*KEY-----[\s\S]*?-----END [A-Z0-9 ]*KEY-----",
    r"\bsk-[A-Za-z0-9_-]{20,}",
    r"\bAKIA[0-9A-Z]{16}\b",
    r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}",
)
ID_CARD_WEIGHTS: tuple[int, ...] = (7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2)
ID_CARD_CHECK_CODES = "10X98765432"  # id_card_check_codes
ID_CARD_CHECK_MOD = 11  # id_card_check_mod
LUHN_MOD = 10  # luhn_mod

_FLAGS = re.ASCII
PHONE_RE = re.compile(PHONE_SOURCE, _FLAGS)
ID_CARD_RE = re.compile(ID_CARD_SOURCE, _FLAGS)
BANK_CARD_RE = re.compile(BANK_CARD_SOURCE, _FLAGS)
BANK_CARD_SEPARATOR_RE = re.compile(BANK_CARD_SEPARATOR_SOURCE, _FLAGS)
SECRET_RES = tuple(re.compile(source, _FLAGS) for source in SECRET_SOURCES)
_LUHN_DOUBLE_OVERFLOW = 9
_MASKABLE_CHAR_RE = re.compile(r"[0-9Xx]", _FLAGS)
_DIGITS_RE = re.compile(r"\d+", _FLAGS)


@dataclass(frozen=True)
class SensitiveHit:
    kind: str
    start: int
    end: int
    text: str


def is_valid_id_card(value: str) -> bool:
    if len(value) != len(ID_CARD_WEIGHTS) + 1:
        return False
    total = 0
    for index, weight in enumerate(ID_CARD_WEIGHTS):
        if not value[index].isascii() or not value[index].isdigit():
            return False
        total += int(value[index]) * weight
    return ID_CARD_CHECK_CODES[total % ID_CARD_CHECK_MOD] == value[-1].upper()


def passes_luhn(digits: str) -> bool:
    if not _DIGITS_RE.fullmatch(digits):
        return False
    total = 0
    double = False
    for char in reversed(digits):
        digit = int(char)
        if double:
            digit *= 2
            if digit > _LUHN_DOUBLE_OVERFLOW:
                digit -= _LUHN_DOUBLE_OVERFLOW
        total += digit
        double = not double
    return total % LUHN_MOD == 0


def _is_bank_card(raw: str) -> bool:
    digits = BANK_CARD_SEPARATOR_RE.sub("", raw)
    return BANK_CARD_MIN_DIGITS <= len(digits) <= BANK_CARD_MAX_DIGITS and passes_luhn(digits)


_RULE_LIST = (
    *((KIND_SECRET, pattern, None) for pattern in SECRET_RES),
    (KIND_ID_CARD, ID_CARD_RE, is_valid_id_card),
    (KIND_BANK_CARD, BANK_CARD_RE, _is_bank_card),
    (KIND_PHONE, PHONE_RE, None),
)


def detect_sensitive(text: str) -> list[SensitiveHit]:
    """检测敏感信息，按出现位置升序返回（与 TS ``detectSensitive`` 同口径）。"""
    hits: list[SensitiveHit] = []
    for kind, pattern, accept in _RULE_LIST:
        for match in pattern.finditer(text):
            start, end = match.span()
            if accept is not None and not accept(match.group(0)):
                continue
            if any(start < hit.end and end > hit.start for hit in hits):
                continue
            hits.append(SensitiveHit(kind, start, end, match.group(0)))
    return sorted(hits, key=lambda hit: hit.start)


def mask_hit_text(hit: SensitiveHit) -> str:
    """单个命中的打码：密钥整体替换，其余保留首尾、中间逐字替换（分隔符原样保留）。"""
    if hit.kind == KIND_SECRET:
        return SECRET_MASK
    keep = MASK_KEEP[hit.kind]
    chars = list(hit.text)
    positions = [index for index, char in enumerate(chars) if _MASKABLE_CHAR_RE.fullmatch(char)]
    mask_to = len(positions) - keep["tail"]
    for order, position in enumerate(positions):
        if keep["head"] <= order < mask_to:
            chars[position] = MASK_CHAR
    return "".join(chars)


def mask_sensitive(text: str, hits: list[SensitiveHit] | None = None) -> str:
    """对命中打码（默认全部）。"""
    ordered = sorted(detect_sensitive(text) if hits is None else hits, key=lambda h: -h.start)
    out = text
    for hit in ordered:
        out = out[: hit.start] + mask_hit_text(hit) + out[hit.end :]
    return out


def mask_with_counts(text: str) -> tuple[str, dict[str, int]]:
    """打码并返回每种规则的命中次数（上下文包 ``redaction.rules`` 用）。"""
    hits = detect_sensitive(text)
    counts: dict[str, int] = {}
    for hit in hits:
        counts[hit.kind] = counts.get(hit.kind, 0) + 1
    return mask_sensitive(text, hits), counts
