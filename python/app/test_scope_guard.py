"""P4-1 scope guard 行为级回归。

本测试覆盖：

1. **未收 scope 时 require_scope 抛 ScopeNotPushedError**：业务消费点必须
   能区分"sidecar 启动早期 / Host 还没 push"和"路径合法但目录不存在"。
2. **scope 已下发后 require_scope 静默通过**：常态业务路径不能因 guard
   误伤。
3. **白名单**：拼错字段名（例如 `password`）必须在开发期暴露，不能静默
   通过。
4. **错误码字面量锁**：`SCOPE_NOT_PUSHED` 是 P5 引入结构化错误时要批量
   替换的字面量，不允许漂移。
5. **业务消费点接入回归**：`install_skill` 在未收 scope 时返回 envelope error；
   `browser` 的 screenshot action 不直接消费 `conversations_dir`，而是经 Security Gateway 落盘。
6. **KB 后端依赖守卫**：缺 `lancedb` 时 `/api/v1/kb/*` 返回
   `KB_BACKEND_UNAVAILABLE` envelope error 而不是 500 traceback；且与
   `SCOPE_NOT_PUSHED` 同时不满足时以后者优先。
"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, Mock, patch

from app import scope_guard
from app.config import config
from app.scope_guard import (
    SCOPE_NOT_PUSHED,
    ScopeNotPushedError,
    has_scope,
    require_scope,
)


class RequireScopeTests(unittest.TestCase):
    def setUp(self) -> None:
        scope_guard.reset_for_test()

    def tearDown(self) -> None:
        scope_guard.reset_for_test()

    def test_raises_when_field_not_pushed(self) -> None:
        with self.assertRaises(ScopeNotPushedError) as cm:
            require_scope("knowledge_base_path")
        err = cm.exception
        self.assertEqual(err.code, SCOPE_NOT_PUSHED)
        self.assertEqual(err.missing, ["knowledge_base_path"])
        self.assertIn(SCOPE_NOT_PUSHED, str(err))

    def test_raises_with_all_missing_fields(self) -> None:
        with self.assertRaises(ScopeNotPushedError) as cm:
            require_scope("user_root", "skills_dir", "knowledge_base_path")
        self.assertEqual(
            sorted(cm.exception.missing),
            sorted(["user_root", "skills_dir", "knowledge_base_path"]),
        )

    def test_silently_returns_when_scope_pushed(self) -> None:
        config.knowledge_base_path = "/tmp/kb"
        config.user_root = "/tmp/user"
        require_scope("knowledge_base_path", "user_root")

    def test_rejects_unknown_field_name(self) -> None:
        with self.assertRaises(ValueError):
            require_scope("password")

    def test_has_scope_returns_false_when_missing(self) -> None:
        self.assertFalse(has_scope("knowledge_base_path"))

    def test_has_scope_returns_true_when_pushed(self) -> None:
        config.user_root = "/tmp"
        self.assertTrue(has_scope("user_root"))

    def test_error_code_literal_is_locked(self) -> None:
        # P5 引入结构化错误时，本字面量需要全仓搜索替换。任何此处的漂移
        # 都会让搜索丢点。
        self.assertEqual(SCOPE_NOT_PUSHED, "SCOPE_NOT_PUSHED")


class SkillRouteGuardTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        scope_guard.reset_for_test()

    def tearDown(self) -> None:
        scope_guard.reset_for_test()

    async def test_mutating_skill_routes_are_not_public(self) -> None:
        from app.api import skill_routes

        routes = {
            (route.path, method)
            for route in skill_routes.router.routes
            for method in (getattr(route, "methods", None) or set())
        }

        self.assertNotIn(("/install", "POST"), routes)
        self.assertNotIn(("/install/preview", "POST"), routes)
        self.assertNotIn(("/install/commit", "POST"), routes)
        self.assertNotIn(("/install/rescan", "POST"), routes)
        self.assertNotIn(("/{name}", "DELETE"), routes)


class BrowserToolGuardTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        scope_guard.reset_for_test()

    def tearDown(self) -> None:
        scope_guard.reset_for_test()

    async def test_browser_screenshot_saves_via_security_gateway_without_scope(self) -> None:
        from app.tools import browser_tool

        proxy = Mock()
        proxy.browser_tool_screenshot = AsyncMock(
            return_value={
                "path": "C:/Users/test/conversations/default/out/browser.png",
                "file_name": "browser.png",
                "file_size": 8,
                "agent_output": {
                    "file_name": "browser.png",
                    "stored_path": "default/out/browser.png",
                    "file_size": 8,
                },
            }
        )

        with patch.object(browser_tool, "_proxy", return_value=proxy):
            result = await browser_tool.browser.ainvoke({"action": "screenshot"})

        proxy.browser_tool_screenshot.assert_awaited_once_with(thread_id="default")
        self.assertIn("浏览器截图已保存", result)
        self.assertNotIn(SCOPE_NOT_PUSHED, result)

    async def test_browser_tools_use_security_gateway_proxy(self) -> None:
        from app.tools import browser_tool

        proxy = Mock()
        proxy.browser_tool_open = AsyncMock(return_value={"message": "opened"})
        proxy.browser_tool_navigate = AsyncMock(return_value={"message": "navigated"})
        proxy.browser_tool_click = AsyncMock(return_value={"message": "clicked"})
        proxy.browser_tool_type = AsyncMock(return_value={"message": "typed"})
        proxy.browser_tool_get_text = AsyncMock(return_value={"text": "hello"})
        proxy.browser_tool_execute_js = AsyncMock(return_value={"text": "42"})
        proxy.browser_tool_close = AsyncMock(return_value={"message": "closed"})

        with patch.object(browser_tool, "_proxy", return_value=proxy):
            self.assertIn(
                "opened",
                await browser_tool.browser.ainvoke({"action": "open", "url": "https://example.com"}),
            )
            self.assertIn(
                "navigated",
                await browser_tool.browser.ainvoke({"action": "navigate", "url": "https://example.com/a"}),
            )
            self.assertIn(
                "clicked",
                await browser_tool.browser.ainvoke({"action": "click", "selector": "#go"}),
            )
            self.assertIn(
                "typed",
                await browser_tool.browser.ainvoke({"action": "type", "selector": "#q", "text": "abc"}),
            )
            self.assertEqual(
                "hello",
                await browser_tool.browser.ainvoke({"action": "text", "selector": "body"}),
            )
            self.assertIn(
                "42",
                await browser_tool.browser.ainvoke({"action": "js", "script": "1 + 1"}),
            )
            self.assertIn("closed", await browser_tool.browser.ainvoke({"action": "close"}))

        proxy.browser_tool_open.assert_awaited_once_with(
            thread_id="default",
            url="https://example.com",
        )
        proxy.browser_tool_navigate.assert_awaited_once_with(
            thread_id="default",
            url="https://example.com/a",
        )
        proxy.browser_tool_click.assert_awaited_once_with(thread_id="default", selector="#go")
        proxy.browser_tool_type.assert_awaited_once_with(
            thread_id="default",
            selector="#q",
            text="abc",
        )
        proxy.browser_tool_get_text.assert_awaited_once_with(thread_id="default", selector="body")
        proxy.browser_tool_execute_js.assert_awaited_once_with(thread_id="default", script="1 + 1")
        proxy.browser_tool_close.assert_awaited_once_with(thread_id="default")

    async def test_browser_tool_surfaces_gateway_error_message(self) -> None:
        # 错误透传：Gateway 返回结构化错误时，工具层必须给出可执行原因，
        # 而不是 "400 Bad Request"。
        from app.security_proxy import BrowserToolError
        from app.tools import browser_tool

        reason = "当前没有可操作的浏览器：请先用 browser 的 open action 打开网页，或在编辑区激活一个浏览器标签"
        proxy = Mock()
        proxy.browser_tool_screenshot = AsyncMock(side_effect=BrowserToolError(reason))

        with patch.object(browser_tool, "_proxy", return_value=proxy):
            result = await browser_tool.browser.ainvoke({"action": "screenshot"})

        self.assertIn(reason, result)
        self.assertNotIn("400 Bad Request", result)


class SecurityProxyBrowserErrorTests(unittest.TestCase):
    """`RustSecurityProxy` 把 Gateway 结构化错误体提取为透明 message。"""

    def test_extract_gateway_error_reads_structured_message(self) -> None:
        import httpx

        from app.security_proxy import _extract_gateway_error

        resp = httpx.Response(
            status_code=400,
            json={"success": False, "error": {"type": "Validation", "message": "未打开浏览器"}},
        )
        self.assertEqual(_extract_gateway_error(resp), "未打开浏览器")

    def test_extract_gateway_error_falls_back_to_status(self) -> None:
        import httpx

        from app.security_proxy import _extract_gateway_error

        resp = httpx.Response(status_code=503, text="upstream down")
        self.assertEqual(_extract_gateway_error(resp), "HTTP 503")


class KbRouteGuardTests(unittest.IsolatedAsyncioTestCase):
    """`/api/v1/kb/*` HTTP 路由必须在 `kb_db_path` 未配置 / 未推送时统一
    返回 envelope error（含 `SCOPE_NOT_PUSHED`），不允许 `KnowledgeStore("")`
    落到 sidecar 进程当前工作目录。"""

    def setUp(self) -> None:
        scope_guard.reset_for_test()

    def tearDown(self) -> None:
        scope_guard.reset_for_test()

    async def test_get_tree_returns_envelope_error_without_scope(self) -> None:
        from app.api import kb_routes

        # 关键：即使 lancedb 未安装，guard 也必须先于 `KnowledgeStore` 构造
        # 触发——否则我们既没法在 CI 跑这条路径，又会把"未配置"和"lancedb
        # 缺包"两种语义在响应里揉到一起。
        with patch.object(kb_routes, "_get_store") as get_store:
            resp = await kb_routes.get_tree()
            get_store.assert_not_called()

        self.assertFalse(resp.success)
        self.assertIn(SCOPE_NOT_PUSHED, resp.error)
        self.assertEqual(resp.code, SCOPE_NOT_PUSHED)
        self.assertTrue(resp.retryable)

    async def test_search_returns_envelope_error_without_scope(self) -> None:
        from app.api import kb_routes

        with patch.object(kb_routes, "_get_search") as get_search:
            resp = await kb_routes.search(q="x")
            get_search.assert_not_called()

        self.assertFalse(resp.success)
        self.assertIn(SCOPE_NOT_PUSHED, resp.error)
        self.assertEqual(resp.code, SCOPE_NOT_PUSHED)
        self.assertTrue(resp.retryable)

    async def test_upload_returns_envelope_error_without_scope(self) -> None:
        from app.api import kb_routes

        # `upload` 是 mutating endpoint，必须同样在读 UploadFile / 构造
        # KnowledgeStore 前被 guard 挡住。这里传 object() 即可：guard 命中后
        # 不会触碰 file.read()。
        with patch.object(kb_routes, "_get_store") as get_store:
            resp = await kb_routes.upload(file=object())  # type: ignore[arg-type]
            get_store.assert_not_called()

        self.assertFalse(resp.success)
        self.assertIn(SCOPE_NOT_PUSHED, resp.error)
        self.assertEqual(resp.code, SCOPE_NOT_PUSHED)
        self.assertTrue(resp.retryable)

    async def test_delete_node_returns_envelope_error_without_scope(self) -> None:
        from app.api import kb_routes

        with patch.object(kb_routes, "_get_store") as get_store:
            resp = await kb_routes.delete_node(path="any")
            get_store.assert_not_called()

        self.assertFalse(resp.success)
        self.assertIn(SCOPE_NOT_PUSHED, resp.error)
        self.assertEqual(resp.code, SCOPE_NOT_PUSHED)
        self.assertTrue(resp.retryable)

    async def test_get_file_detail_returns_envelope_error_without_scope(self) -> None:
        from app.api import kb_routes

        with patch.object(kb_routes, "_get_store") as get_store:
            resp = await kb_routes.get_file_detail(path="any")
            get_store.assert_not_called()

        self.assertFalse(resp.success)
        self.assertIn(SCOPE_NOT_PUSHED, resp.error)
        self.assertEqual(resp.code, SCOPE_NOT_PUSHED)
        self.assertTrue(resp.retryable)


class KbBackendGuardTests(unittest.IsolatedAsyncioTestCase):
    """缺 `lancedb` 时 KB 路由必须返回 `KB_BACKEND_UNAVAILABLE` envelope error。

    回归一个真实事故：`kb_routes` 为了让 `codegen:sidecar` 在没有可选 ML 依赖
    的环境也能导出 OpenAPI，把 lancedb 改成 lazy import；副作用是 `main.py`
    的 `except ImportError` 兜底再也不会触发——路由照常挂载，缺包变成请求期
    未捕获的 `ModuleNotFoundError`，前端只能看到 HTTP 500 traceback。
    """

    def setUp(self) -> None:
        scope_guard.reset_for_test()
        # 让 scope 守卫放行，把后端守卫这一层单独露出来。
        config.kb_db_path = "/tmp/kb/.lancedb"

    def tearDown(self) -> None:
        scope_guard.reset_for_test()

    def test_require_backend_translates_import_error(self) -> None:
        from app.api import kb_routes

        with patch.object(
            kb_routes.importlib,
            "import_module",
            side_effect=ImportError("No module named 'lancedb'"),
        ):
            with self.assertRaises(kb_routes.KBBackendUnavailableError) as cm:
                kb_routes._require_kb_backend()

        self.assertEqual(cm.exception.code, kb_routes.KB_BACKEND_UNAVAILABLE)
        self.assertEqual(cm.exception.module_name, "lancedb")
        # 错误文本必须带可操作指引，否则前端 banner 等于只说了"坏了"。
        self.assertIn("requirements.txt", str(cm.exception))

    def test_require_backend_passes_when_lancedb_installed(self) -> None:
        from app.api import kb_routes

        try:
            import lancedb  # noqa: F401
        except ImportError:
            self.skipTest("本环境未安装 lancedb，跳过 happy path")
        kb_routes._require_kb_backend()  # 不抛即为通过

    async def test_get_tree_reports_backend_error_before_touching_store(self) -> None:
        from app.api import kb_routes

        with (
            patch.object(
                kb_routes,
                "_require_kb_backend",
                side_effect=kb_routes.KBBackendUnavailableError("lancedb", "No module named 'lancedb'"),
            ),
            patch.object(kb_routes, "_get_store") as get_store,
        ):
            resp = await kb_routes.get_tree()
            get_store.assert_not_called()

        self.assertFalse(resp.success)
        self.assertEqual(resp.code, kb_routes.KB_BACKEND_UNAVAILABLE)
        # 不可重试：不装包，重试多少次都是同一个结果。
        self.assertFalse(resp.retryable)

    async def test_missing_scope_takes_precedence_over_missing_backend(self) -> None:
        """两个守卫同时不满足时必须先报 scope。

        "KB 目录没配"是用户在设置页能自己解决的那个；先报缺包会把用户推向
        一条他根本不需要走的路。
        """
        from app.api import kb_routes

        scope_guard.reset_for_test()  # 清掉 setUp 写入的 kb_db_path
        with patch.object(
            kb_routes,
            "_require_kb_backend",
            side_effect=kb_routes.KBBackendUnavailableError("lancedb", "x"),
        ):
            resp = await kb_routes.get_tree()

        self.assertEqual(resp.code, SCOPE_NOT_PUSHED)


class IdentityAllowedFieldsTests(unittest.TestCase):
    """identity 三字段必须与 `_ALLOWED_FIELDS` 形状一致；P11 启动时只需
    把"是否非空"换成"是否携带真实 JWT claim"，白名单不变。"""

    def setUp(self) -> None:
        scope_guard.reset_for_test()

    def tearDown(self) -> None:
        scope_guard.reset_for_test()

    def test_department_id_is_in_allowed_fields(self) -> None:
        # 先确保 require_scope("department_id") 不会在白名单层就抛 ValueError。
        try:
            require_scope("department_id")
        except ScopeNotPushedError:
            pass  # 字段未推送是正确语义
        except ValueError as e:
            self.fail(f"department_id should be allowed but got: {e}")

    def test_kb_db_path_is_in_allowed_fields(self) -> None:
        try:
            require_scope("kb_db_path")
        except ScopeNotPushedError:
            pass  # 字段未推送是正确语义
        except ValueError as e:
            self.fail(f"kb_db_path should be allowed but got: {e}")


class ScopePushIntegrationTests(unittest.IsolatedAsyncioTestCase):
    """`POST /api/v1/settings/scope` 收到 identity 后必须把三段全部写进
    `app.config`，否则 P4-1 形状预留与 P11 真值替换会脱节。"""

    def setUp(self) -> None:
        scope_guard.reset_for_test()  # identity 三字段也在白名单里，会一起清

    def tearDown(self) -> None:
        scope_guard.reset_for_test()

    async def test_push_scope_writes_identity_into_config(self) -> None:
        from app.api import settings_routes

        req = settings_routes.ScopeUpdate(
            user_root="/tmp/u",
            conversations_dir="/tmp/u/conversations",
            skills_dir="/tmp/u/skills",
            cache_dir="/tmp/u/cache",
            knowledge_base_path="/tmp/u/kb",
            identity=settings_routes.IdentitySettings(
                tenant_id="default",
                user_id="uid-xyz",
                department_id=None,
            ),
        )
        # `start_watcher` 会读 config.skills_dir，patch 掉避免真起后台任务。
        with patch("app.skills.watcher.start_watcher"):
            resp = await settings_routes.push_scope(req)
        self.assertTrue(resp.success)

        self.assertEqual(config.tenant_id, "default")
        self.assertEqual(config.user_id, "uid-xyz")
        self.assertEqual(config.department_id, "")  # None → 空串归一化


if __name__ == "__main__":
    unittest.main()
