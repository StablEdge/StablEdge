"""``LOCAL_CLI_INSTALL_*`` 五处一致：宿主 codes.rs、sidecar errors.py、前端 constantsErrors.ts、
两份 skills.json 的 ``cli.error.*`` 文案、docs/error-codes.md；以及结果卡识别的「可能没装完」标记行。"""

from __future__ import annotations

import json
import re
from pathlib import Path

from app.cli import errors
from app.tools.cli_install import PARTIAL_INSTALL_HINT_LINE

_ROOT = Path(__file__).resolve().parents[3]
_CODE = re.compile(r"\bLOCAL_CLI_INSTALL_[A-Z_]+\b")
_TS_STRING_CONST = re.compile(r'^export const (\w+) = "((?:[^"\\]|\\.)*)";$', re.MULTILINE)
_SKILLS_LOCALES = ("zh-CN", "en-US")
_I18N_PREFIX = "cli.error."


def _codes_in(relative: str) -> set[str]:
    return set(_CODE.findall((_ROOT / relative).read_text(encoding="utf-8")))


def test_install_codes_match_across_five_places() -> None:
    expected = set(errors.CLI_INSTALL_ERROR_CODES)
    assert len(expected) == 5
    assert _codes_in("src-tauri/src/cli/codes.rs") == expected
    assert _codes_in("python/app/cli/errors.py") == expected
    assert _codes_in("src/features/abilities/cli/constantsErrors.ts") == expected
    assert _codes_in("docs/error-codes.md") == expected
    for locale in _SKILLS_LOCALES:
        skills = json.loads((_ROOT / f"src/i18n/locales/{locale}/skills.json").read_text(encoding="utf-8"))
        keys = {key.removeprefix(_I18N_PREFIX) for key in skills if key.startswith(_I18N_PREFIX)}
        assert expected <= keys, locale


def test_partial_install_marker_matches_frontend() -> None:
    source = (_ROOT / "src/features/chat/tool-output/constants.ts").read_text(encoding="utf-8")
    constants = dict(_TS_STRING_CONST.findall(source))
    assert constants["CLI_PARTIAL_INSTALL_HINT_MARKER"] == PARTIAL_INSTALL_HINT_LINE
