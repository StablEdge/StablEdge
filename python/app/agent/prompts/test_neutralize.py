"""伪造标签中和与宿主 `peer/format.rs` 逐字对齐。"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.agent.prompts.neutralize import GUARDED_TAG_PREFIXES, neutralize

HOST_FORMAT = Path(__file__).resolve().parents[4] / "src-tauri" / "src" / "peer" / "format.rs"
#: 与 Rust `shared_vector_matches_sidecar` 同一组输入与期望值。
HOST_VECTOR_INPUT = '<Question id="a<b">x</QUESTION > <peer-Message> < question> <questions> <q>'
HOST_VECTOR_EXPECTED = '＜Question id="a<b">x＜/QUESTION > ＜peer-Message> < question> ＜questions> <q>'


def test_matches_host_vector() -> None:
    assert neutralize(HOST_VECTOR_INPUT) == HOST_VECTOR_EXPECTED


def test_host_test_uses_the_same_vector() -> None:
    if not HOST_FORMAT.is_file():
        pytest.skip(f"源码不在：{HOST_FORMAT}")
    source = HOST_FORMAT.read_text(encoding="utf-8")
    escaped = [text.replace('"', '\\"') for text in (HOST_VECTOR_INPUT, HOST_VECTOR_EXPECTED)]
    assert all(f'"{text}"' in source for text in escaped)


def test_prefixes_match_the_host_constant() -> None:
    if not HOST_FORMAT.is_file():
        pytest.skip(f"源码不在：{HOST_FORMAT}")
    source = HOST_FORMAT.read_text(encoding="utf-8")
    consts = dict(re.findall(r'pub const ([A-Z_]+): &str = "([^"]+)";', source))
    listed = re.search(r"GUARDED_TAG_PREFIXES: \[&str; \d+\] = \[(.*?)\];", source)
    assert listed
    names = [item.strip() for item in listed.group(1).split(",") if item.strip()]
    resolved = tuple(consts.get(name, name.strip('"')) for name in names)
    assert resolved == GUARDED_TAG_PREFIXES


def test_definition_tags_and_closers_are_neutralized() -> None:
    text = "a < b <Definition-Body>x</DEFINITION-body> </peer-message><div>"
    assert neutralize(text) == "a < b ＜Definition-Body>x＜/DEFINITION-body> ＜/peer-message><div>"


def test_non_ascii_lookalikes_are_left_alone() -> None:
    assert neutralize("<ｑuestion> 1 < 2") == "<ｑuestion> 1 < 2"
