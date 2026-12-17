"""``share_redaction``（0.4.7 P11）：镜像常量与真源 JSON 一致、契约向量与 TS 同口径。"""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path

import pytest

from app import share_redaction as sr

_HERE = Path(__file__).parent
RULES = json.loads((_HERE / "share_redaction_rules.json").read_text(encoding="utf-8"))
VECTORS = json.loads((_HERE / "share_redaction_vectors.json").read_text(encoding="utf-8"))


def test_mirror_matches_rules_json() -> None:
    kinds = RULES["kinds"]
    assert (sr.KIND_PHONE, sr.KIND_ID_CARD, sr.KIND_BANK_CARD, sr.KIND_SECRET) == (
        kinds["phone"],
        kinds["id_card"],
        kinds["bank_card"],
        kinds["secret"],
    )
    assert sr.MASK_CHAR == RULES["mask_char"]
    assert sr.SECRET_MASK == RULES["secret_mask"]
    assert sr.MASK_KEEP == RULES["mask_keep"]
    assert sr.PHONE_SOURCE == RULES["phone_re"]
    assert sr.ID_CARD_SOURCE == RULES["id_card_re"]
    assert sr.BANK_CARD_SOURCE == RULES["bank_card_re"]
    assert sr.BANK_CARD_SEPARATOR_SOURCE == RULES["bank_card_separator_re"]
    assert sr.BANK_CARD_MIN_DIGITS == RULES["bank_card_min_digits"]
    assert sr.BANK_CARD_MAX_DIGITS == RULES["bank_card_max_digits"]
    assert list(sr.SECRET_SOURCES) == RULES["secret_res"]
    assert list(sr.ID_CARD_WEIGHTS) == RULES["id_card_weights"]
    assert sr.ID_CARD_CHECK_CODES == RULES["id_card_check_codes"]
    assert sr.ID_CARD_CHECK_MOD == RULES["id_card_check_mod"]
    assert sr.LUHN_MOD == RULES["luhn_mod"]


@pytest.mark.parametrize("case", VECTORS["cases"], ids=[c["name"] for c in VECTORS["cases"]])
def test_vectors(case: dict) -> None:
    assert [asdict(hit) for hit in sr.detect_sensitive(case["text"])] == case["hits"]
    assert sr.mask_sensitive(case["text"]) == case["masked"]


def test_mask_with_counts() -> None:
    masked, counts = sr.mask_with_counts("13812345678 / 13912345678 / sk-" + "a" * 24)
    assert counts == {sr.KIND_PHONE: 2, sr.KIND_SECRET: 1}
    assert sr.SECRET_MASK in masked
