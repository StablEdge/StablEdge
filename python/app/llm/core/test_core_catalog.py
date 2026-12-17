"""`core.catalog`：组件公开模型表转成 DAB 目录形状。"""

from __future__ import annotations

from app.llm.core.catalog import catalog_payload


def test_catalog_payload_maps_public_models_to_dab_shape() -> None:
    effort = {"id": "high", "label": "High", "is_default": True}
    payload = catalog_payload(
        {
            "items": [
                {
                    "model_id": "a",
                    "display_name": "A",
                    "provider": "x",
                    "description": "d",
                    "provider_model_name": "up-a",
                    "pricing": {"currency": "CNY"},
                    "max_output_tokens": 8192,
                    "thinking_efforts": [effort],
                    "capabilities": {"is_multimodal": True, "context_window_tokens": None},
                },
                {"model_id": "img", "modality": "image"},
                {"display_name": "no id"},
            ]
        }
    )
    assert payload == {
        "models": [
            {
                "model_key": "a",
                "icon": "a",
                "display_name": "A",
                "description": "d",
                "thinking_efforts": [effort],
                "capabilities": {
                    "pricing": {"currency": "CNY"},
                    "provider_model_name": "up-a",
                    "max_output_tokens": 8192,
                    "is_multimodal": True,
                },
            }
        ]
    }


def test_catalog_payload_copies_brand_and_cache_ttls_only_when_given() -> None:
    brand = {"id": "brand-a", "name": "品牌甲"}
    payload = catalog_payload(
        {
            "items": [
                {
                    "model_id": "a",
                    "capabilities": {
                        "brand": brand,
                        "prompt_cache_ttls": ["5m", "1h"],
                        "prompt_cache_ttl_default": "5m",
                    },
                },
                {"model_id": "b", "capabilities": {"brand": None, "prompt_cache_ttls": None}},
            ]
        }
    )
    first, second = payload["models"]
    assert first["capabilities"] == {
        "brand": brand,
        "prompt_cache_ttls": ["5m", "1h"],
        "prompt_cache_ttl_default": "5m",
    }
    assert second["capabilities"] == {}


def test_catalog_payload_forwards_chat_and_tools_flags_including_false() -> None:
    payload = catalog_payload(
        {
            "items": [
                {"model_id": "embed", "capabilities": {"chat": False}},
                {"model_id": "llm", "capabilities": {"chat": True, "tools": True}},
                {"model_id": "small", "capabilities": {"tools": False}},
                {"model_id": "old", "capabilities": {}},
            ]
        }
    )
    embed, llm, small, old = payload["models"]
    assert embed["capabilities"] == {"chat": False}
    assert llm["capabilities"] == {"chat": True, "tools": True}
    assert small["capabilities"] == {"tools": False}
    assert "chat" not in old["capabilities"]
    assert "tools" not in old["capabilities"]
