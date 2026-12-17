"""推理请求遇到「他处改密」401 的收口（内测问题 0077）。

- DAB 透传 UB 的 401 + ``PASSWORD_CHANGED``：``code`` 记为 ``PASSWORD_CHANGED``，改抛与宿主同形的
  ``CREDENTIAL_SESSION_INVALID``（带 ``error=PASSWORD_CHANGED`` 标记），并标记凭据提供器；
- 不重试、不降级为非流式、不走首帧前凭据续期；
- 普通 401 / 其它 code 保持原逻辑。
"""

from __future__ import annotations

import re
import unittest
from unittest.mock import patch

import httpx

from app.credentials import CODE_SESSION_INVALID, CredentialLeaseError, credential_provider
from app.credentials.testing import installed_lease
from app.llm.proxy.auth_revoked import http_error_from_response, is_password_changed, password_changed_guard
from app.llm.proxy.errors import BackendProxyHttpError, error_from_response
from app.llm.proxy.model import BackendProxyChatModel
from app.primitives.messages import HumanMessage

_MSGS = [HumanMessage(content="hi")]
_DAB_PASSWORD_CHANGED = {"detail": {"code": 401, "message": "token revoked", "error": "PASSWORD_CHANGED"}}
_DAB_PLAIN_401 = {"detail": {"code": 401, "message": "token revoked"}}
_FRONTEND_TAG = re.compile(r"\berror=PASSWORD_CHANGED\b")


def _http_error(status: int, body: dict) -> BackendProxyHttpError:
    return http_error_from_response(httpx.Response(status, json=body))


class ErrorFromResponseTests(unittest.TestCase):
    def test_password_changed_body_sets_the_code(self) -> None:
        error = _http_error(401, _DAB_PASSWORD_CHANGED)
        self.assertEqual(error.info.code, "PASSWORD_CHANGED")
        self.assertTrue(is_password_changed(error))

    def test_only_the_code_differs_from_the_generic_parser(self) -> None:
        response = httpx.Response(401, json=_DAB_PASSWORD_CHANGED)
        generic = error_from_response(response)
        reclassified = http_error_from_response(response)
        self.assertNotEqual(generic.info.code, "PASSWORD_CHANGED")
        self.assertFalse(is_password_changed(generic))
        self.assertEqual(reclassified.info.category, generic.info.category)
        self.assertEqual(reclassified.info.detail, generic.info.detail)
        self.assertEqual(str(reclassified), str(generic))

    def test_non_json_401_keeps_the_generic_error(self) -> None:
        response = httpx.Response(401, content=b"<html>unauthorized</html>")
        self.assertEqual(http_error_from_response(response).info, error_from_response(response).info)

    def test_plain_401_and_other_statuses_keep_their_code(self) -> None:
        self.assertFalse(is_password_changed(_http_error(401, _DAB_PLAIN_401)))
        self.assertNotEqual(_http_error(403, _DAB_PASSWORD_CHANGED).info.code, "PASSWORD_CHANGED")

    def test_detects_through_wrapped_exceptions(self) -> None:
        try:
            try:
                raise _http_error(401, _DAB_PASSWORD_CHANGED)
            except BackendProxyHttpError as inner:
                raise RuntimeError("wrapped by langchain") from inner
        except RuntimeError as outer:
            self.assertTrue(is_password_changed(outer))


class GuardTests(unittest.TestCase):
    def test_hit_marks_provider_and_raises_session_invalid(self) -> None:
        with installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-a"):
            with self.assertRaises(CredentialLeaseError) as raised:
                with password_changed_guard("ctx-a"):
                    raise _http_error(401, _DAB_PASSWORD_CHANGED)
            self.assertEqual(raised.exception.code, CODE_SESSION_INVALID)
            self.assertTrue(raised.exception.requires_reauth)
            self.assertRegex(str(raised.exception), _FRONTEND_TAG)
            self.assertIsInstance(raised.exception.__cause__, BackendProxyHttpError)
            self.assertEqual(credential_provider()._password_changed_context, "ctx-a")
            self.assertIsNone(credential_provider().peek())
        self.assertIsNone(credential_provider()._password_changed_context)

    def test_miss_passes_the_original_error_through(self) -> None:
        with installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-b"):
            original = _http_error(401, _DAB_PLAIN_401)
            with self.assertRaises(BackendProxyHttpError) as raised:
                with password_changed_guard("ctx-b"):
                    raise original
            self.assertIs(raised.exception, original)
            self.assertIsNone(credential_provider()._password_changed_context)
            self.assertIsNotNone(credential_provider().peek())


class ModelTests(unittest.IsolatedAsyncioTestCase):
    async def test_astream_raises_session_invalid_without_fallback_or_recovery(self) -> None:
        model = BackendProxyChatModel(model_key="test-model")

        async def failing_stream(**_kwargs):
            raise _http_error(401, _DAB_PASSWORD_CHANGED)
            yield  # pragma: no cover - async generator marker

        with (
            installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-c"),
            patch("app.llm.proxy.model.run_stream_async", failing_stream),
            patch.object(BackendProxyChatModel, "_agenerate") as generate,
            patch.object(BackendProxyChatModel, "_arecover_expired_credentials") as recover,
        ):
            with self.assertRaises(CredentialLeaseError) as raised:
                async for _chunk in model._astream(_MSGS):
                    pass
            self.assertRegex(str(raised.exception), _FRONTEND_TAG)
            self.assertEqual(credential_provider()._password_changed_context, "ctx-c")
            generate.assert_not_called()
            recover.assert_not_called()

    async def test_agenerate_raises_session_invalid(self) -> None:
        model = BackendProxyChatModel(model_key="test-model")

        async def failing_generate(**_kwargs):
            raise _http_error(401, _DAB_PASSWORD_CHANGED)

        with (
            installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-d"),
            patch("app.llm.proxy.model.run_generate_async", failing_generate),
        ):
            with self.assertRaises(CredentialLeaseError):
                await model._agenerate(_MSGS)

    def test_sync_stream_raises_session_invalid_without_fallback(self) -> None:
        model = BackendProxyChatModel(model_key="test-model")

        def failing_stream(**_kwargs):
            raise _http_error(401, _DAB_PASSWORD_CHANGED)
            yield  # pragma: no cover - generator marker

        with (
            installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-e"),
            patch("app.llm.proxy.model.run_stream", failing_stream),
            patch.object(BackendProxyChatModel, "_generate") as generate,
        ):
            with self.assertRaises(CredentialLeaseError):
                list(model._stream(_MSGS))
            generate.assert_not_called()

    def test_sync_generate_raises_session_invalid(self) -> None:
        model = BackendProxyChatModel(model_key="test-model")

        def failing_generate(**_kwargs):
            raise _http_error(401, _DAB_PASSWORD_CHANGED)

        with (
            installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-f"),
            patch("app.llm.proxy.model.run_generate", failing_generate),
        ):
            with self.assertRaises(CredentialLeaseError):
                model._generate(_MSGS)
            self.assertEqual(credential_provider()._password_changed_context, "ctx-f")

    async def test_plain_401_passes_through_every_path(self) -> None:
        model = BackendProxyChatModel(model_key="test-model")

        async def failing_generate(**_kwargs):
            raise _http_error(401, _DAB_PLAIN_401)

        with (
            installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-g"),
            patch("app.llm.proxy.model.run_generate_async", failing_generate),
        ):
            with self.assertRaises(BackendProxyHttpError):
                await model._agenerate(_MSGS)
            self.assertIsNone(credential_provider()._password_changed_context)


if __name__ == "__main__":
    unittest.main()
