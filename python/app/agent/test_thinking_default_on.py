"""P-010：按模型思考能力（目录扁平字段 has_thinking / supports_thinking_disabled / default_thinking）出思考参数。

- 默认不思考（default_on=False）时，开启且没选档位也要明确发 thinking=enabled；
- 不支持思考（supported=False）时什么都不发，state 里留着的档位也不发；
- 关不掉（can_disable=False）时不发 thinking=disabled，用户之前关过也当开；
- 能力未知（含团队版）照旧。
"""

from __future__ import annotations

import unittest
from unittest import mock

from app.agent.slot_effort import state_thinking_params, thinking_params
from app.llm import model_catalog
from app.llm.core.catalog import THINKING_CAPS_FIELD, _model, _thinking_caps
from app.llm.proxy.constants import PARAM_REASONING_EFFORT, PARAM_THINKING, THINKING_DISABLED, THINKING_ENABLED

_DEFAULT_OFF = {"supported": True, "default_on": False}
_FORCED = {"supported": True, "can_disable": False}
_UNSUPPORTED = {"supported": False}


class ThinkingParamsDefaultOnTests(unittest.TestCase):
    def test_default_off_without_effort_sends_enabled(self) -> None:
        self.assertEqual(thinking_params(True, None, caps=_DEFAULT_OFF), {PARAM_THINKING: THINKING_ENABLED})

    def test_unknown_or_default_on_behaviour_is_unchanged(self) -> None:
        self.assertEqual(thinking_params(True, None), {})
        self.assertEqual(thinking_params(True, None, caps={"default_on": True}), {})
        self.assertEqual(thinking_params(False, None), {PARAM_THINKING: THINKING_DISABLED})
        self.assertEqual(
            thinking_params(True, "high"), {PARAM_THINKING: THINKING_ENABLED, PARAM_REASONING_EFFORT: "high"}
        )

    def test_effort_wins_over_default_off(self) -> None:
        self.assertEqual(
            thinking_params(True, "high", caps=_DEFAULT_OFF),
            {PARAM_THINKING: THINKING_ENABLED, PARAM_REASONING_EFFORT: "high"},
        )

    def test_off_stays_off(self) -> None:
        self.assertEqual(thinking_params(False, None, caps=_DEFAULT_OFF), {PARAM_THINKING: THINKING_DISABLED})

    def test_state_applies_default_on_only_when_explicitly_enabled(self) -> None:
        self.assertEqual(
            state_thinking_params({"enable_thinking": True}, caps=_DEFAULT_OFF),
            {PARAM_THINKING: THINKING_ENABLED},
        )
        self.assertEqual(state_thinking_params({}, caps=_DEFAULT_OFF), {})


class ThinkingParamsLockedAndHiddenTests(unittest.TestCase):
    """桌面审查两处必修：锁在开时不发 disabled；按钮隐藏时不发任何思考参数。"""

    def test_forced_model_never_gets_disabled(self) -> None:
        # 用户之前关过思考，再换到关不掉思考的模型：按钮锁在开，请求也不能带 disabled。
        self.assertEqual(state_thinking_params({"enable_thinking": False}, caps=_FORCED), {})
        self.assertEqual(thinking_params(False, None, caps=_FORCED), {})
        self.assertEqual(
            state_thinking_params({"enable_thinking": False, "reasoning_effort": "max"}, caps=_FORCED),
            {PARAM_THINKING: THINKING_ENABLED, PARAM_REASONING_EFFORT: "max"},
        )
        # 关不掉且默认不开（数据上自相矛盾时）也只会发 enabled，不会发 disabled。
        both = {**_FORCED, "default_on": False}
        self.assertEqual(
            state_thinking_params({"enable_thinking": True}, caps=both), {PARAM_THINKING: THINKING_ENABLED}
        )

    def test_unsupported_model_gets_no_thinking_params_at_all(self) -> None:
        for state in (
            {},
            {"enable_thinking": True, "reasoning_effort": "high"},
            {"enable_thinking": False},
            {"reasoning_effort": "low"},
        ):
            self.assertEqual(state_thinking_params(state, caps=_UNSUPPORTED), {}, state)
        self.assertEqual(thinking_params(True, "high", caps={**_UNSUPPORTED, "default_on": False}), {})


class CatalogThinkingCapsTests(unittest.TestCase):
    def test_maps_known_booleans_only(self) -> None:
        item = {
            THINKING_CAPS_FIELD: {
                "has_thinking": True,
                "thinking_forced": None,
                "supports_thinking_disabled": True,
                "default_thinking": False,
            }
        }
        self.assertEqual(
            _thinking_caps(item),
            {"has_thinking": True, "supports_thinking_disabled": True, "default_thinking": False},
        )

    def test_forced_folds_into_cannot_disable(self) -> None:
        caps = _thinking_caps({THINKING_CAPS_FIELD: {"thinking_forced": True, "supports_thinking_disabled": True}})
        self.assertEqual(caps, {"has_thinking": True, "supports_thinking_disabled": False})
        self.assertNotIn("thinking_forced", caps)

    def test_missing_or_all_unknown_is_empty(self) -> None:
        self.assertEqual(_thinking_caps({}), {})
        self.assertEqual(_thinking_caps({THINKING_CAPS_FIELD: {"has_thinking": None}}), {})
        self.assertEqual(_thinking_caps({THINKING_CAPS_FIELD: "yes"}), {})

    def test_model_puts_flat_thinking_fields_and_source_under_capabilities(self) -> None:
        out = _model(
            {
                "model_id": "m",
                THINKING_CAPS_FIELD: {"has_thinking": True, "default_thinking": False},
                "capabilities": {
                    "source": {"provider_id": "qwen", "provider_name": "通义千问", "host": "dashscope.aliyuncs.com"},
                },
            }
        )
        assert out is not None
        caps = out["capabilities"]
        self.assertNotIn(THINKING_CAPS_FIELD, out)
        self.assertNotIn("thinking", caps)
        self.assertIs(caps["has_thinking"], True)
        self.assertIs(caps["default_thinking"], False)
        self.assertNotIn("supports_thinking_disabled", caps)
        self.assertEqual(caps["source"]["host"], "dashscope.aliyuncs.com")

    def test_model_without_caps_has_no_thinking_or_source(self) -> None:
        out = _model({"model_id": "m", "capabilities": {"source": {"host": ""}}})
        assert out is not None
        for field in ("thinking", "has_thinking", "supports_thinking_disabled", "default_thinking", "source"):
            self.assertNotIn(field, out["capabilities"])


class ThinkingCapsLookupTests(unittest.TestCase):
    def _catalog(self, flat: dict | None) -> dict:
        return {"models": [{"model_key": "m", "capabilities": dict(flat or {})}]}

    def _lookup(self, catalog: dict, *, installed: bool = True, key: str = "m") -> dict | None:
        with (
            mock.patch.object(model_catalog.core_client, "is_installed", return_value=installed),
            mock.patch.object(model_catalog, "local_catalog", return_value=catalog),
        ):
            return model_catalog.thinking_caps_of(key)

    def test_returns_known_keys_or_none(self) -> None:
        self.assertEqual(
            self._lookup(self._catalog({"has_thinking": True, "default_thinking": False})),
            {"supported": True, "default_on": False},
        )
        self.assertEqual(
            self._lookup(self._catalog({"has_thinking": True, "supports_thinking_disabled": False})),
            {"supported": True, "can_disable": False},
        )
        self.assertEqual(self._lookup(self._catalog({"has_thinking": False})), {"supported": False})
        self.assertIsNone(self._lookup(self._catalog({"has_thinking": None})))
        self.assertIsNone(self._lookup(self._catalog(None)))

    def test_team_edition_and_unknown_model_are_none(self) -> None:
        caps = self._catalog({"has_thinking": True, "default_thinking": False})
        self.assertIsNone(self._lookup(caps, installed=False))
        self.assertIsNone(self._lookup(caps, key="other"))

    def test_catalog_failure_is_none(self) -> None:
        with (
            mock.patch.object(model_catalog.core_client, "is_installed", return_value=True),
            mock.patch.object(model_catalog, "local_catalog", side_effect=RuntimeError("down")),
        ):
            self.assertIsNone(model_catalog.thinking_caps_of("m"))


if __name__ == "__main__":
    unittest.main()
