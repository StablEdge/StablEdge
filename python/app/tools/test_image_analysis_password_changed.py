"""视觉调用遇到「他处改密」401（内测问题 0077）：标记凭据提供器，工具返回改密提示；普通 401 不变。"""

from __future__ import annotations

import unittest
from unittest.mock import patch

import httpx

from app.credentials import credential_provider
from app.credentials.password_changed import PASSWORD_CHANGED_TOOL_MESSAGE
from app.credentials.testing import installed_lease
from app.tools import image_analysis

_CTX = "ctx-vision"
_PASSWORD_CHANGED = {"detail": {"code": 401, "message": "token revoked", "error": "PASSWORD_CHANGED"}}
_PLAIN_401 = {"detail": {"code": 401, "message": "token revoked"}}


def _client_returning(status: int, body: dict) -> type:
    class Client:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args) -> None:
            return None

        async def post(self, url, *, json, headers):
            return httpx.Response(status, json=body, request=httpx.Request("POST", url))

    return Client


class VisionPasswordChangedTests(unittest.IsolatedAsyncioTestCase):
    async def _call(self, status: int, body: dict) -> tuple[str, str | None]:
        with (
            installed_lease(agent_backend_url="http://dab", auth_context_id=_CTX),
            patch("httpx.AsyncClient", _client_returning(status, body)),
        ):
            result = await image_analysis.call_vision([{"type": "text", "text": "describe"}], model_key="vision")
            return result, credential_provider()._password_changed_context

    async def test_password_changed_marks_provider_and_returns_hint(self) -> None:
        result, marked = await self._call(401, _PASSWORD_CHANGED)
        self.assertIn(PASSWORD_CHANGED_TOOL_MESSAGE, result)
        self.assertTrue(result.startswith("Vision model error: "))
        self.assertEqual(marked, _CTX)

    async def test_plain_401_keeps_old_behaviour(self) -> None:
        result, marked = await self._call(401, _PLAIN_401)
        self.assertTrue(result.startswith("Vision model error: "))
        self.assertNotIn(PASSWORD_CHANGED_TOOL_MESSAGE, result)
        self.assertIn("401", result)
        self.assertIsNone(marked)


if __name__ == "__main__":
    unittest.main()
