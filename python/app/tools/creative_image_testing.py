"""creative_image 测试共用的 DAB 响应固件（只给测试用，生产代码不导入）。

模拟 ``/models``、``/capabilities`` 与 ``/capabilities/{name}`` 三个接口的返回，
供 ``test_creative_image.py`` 与 ``test_creative_image_timeout.py`` 共用。
"""

from __future__ import annotations


def catalog() -> dict[str, object]:
    return {
        "models": [
            {
                "model": "doubao-seedream-5-0-lite-260128",
                "display_name": "Seedream 5.0 Lite",
                "capability_summary": {
                    "background_values": ["auto", "transparent", "opaque"],
                    "output_format_values": ["png", "webp", "jpeg"],
                    "mode_values": [
                        "text_to_image",
                        "text_to_images",
                        "image_to_image",
                        "images_to_image",
                        "images_to_images",
                    ],
                },
            }
        ]
    }


def capabilities() -> dict[str, object]:
    return {
        "models": [
            {
                "model_id": "Seedream 5.0 Lite",
                "provider_model": "doubao-seedream-5-0-lite-260128",
                "capability_summary": catalog()["models"][0]["capability_summary"],
            }
        ]
    }


def detail() -> dict[str, object]:
    return {
        **capabilities()["models"][0],
        "notes": "多图输出要求 prompt 明确写生成一组共 N 张。",
    }
