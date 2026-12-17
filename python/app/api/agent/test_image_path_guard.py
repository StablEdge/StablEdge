"""Q161⑧：图片附件读取限定宿主下发根目录，覆盖合法读取与各类越权拒绝。"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from app.agent.prompts.scope_hint import current_scope_snapshot
from app.api.agent import image_path_guard as guard
from app.api.agent import image_payload_store as store
from app.api.agent.contracts import ImageAttachment
from app.config import config

_PNG_BYTES = b"\x89PNG\r\n\x1a\nfake-image"
_IS_WINDOWS = sys.platform == "win32"
# Windows 普通用户无 SeCreateSymbolicLinkPrivilege（WinError 1314），建不了符号链接；
# 同类逃逸在 Windows 上由 junction 用例覆盖。
_SYMLINK_SKIP_REASON = "Windows 下非管理员/未开开发者模式无法创建符号链接（WinError 1314），由 junction 用例覆盖"


class _GuardCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        base = Path(self._tmp.name).resolve()
        self.conv = base / "user" / "conversations"
        self.workspace = base / "workspace"
        self.outside = base / "outside"
        for directory in (self.conv / "thread-1" / "in", self.workspace, self.outside):
            directory.mkdir(parents=True)
        self.secret = self.outside / "secret.png"
        self.secret.write_bytes(_PNG_BYTES)
        self._saved = (config.user_root, config.cache_dir, config.conversations_dir, config.workspace_root)
        config.user_root = config.cache_dir = ""
        config.conversations_dir = str(self.conv)
        config.workspace_root = str(self.workspace)

    def tearDown(self) -> None:
        config.user_root, config.cache_dir, config.conversations_dir, config.workspace_root = self._saved
        self._tmp.cleanup()

    def _resolve(self, path: str) -> str | None:
        att = ImageAttachment(path=path, name="x.png", mime_type="image/png")
        return store.resolve_image_data_url(att, thread_id="thread-1")


class AllowedPathTests(_GuardCase):
    def test_conversation_attachment_is_readable(self) -> None:
        legal = self.conv / "thread-1" / "in" / "tf-1.png"
        legal.write_bytes(_PNG_BYTES)
        self.assertEqual(guard.resolve_allowed_image_path(str(legal)), legal)
        self.assertIsNotNone(self._resolve(str(legal)))

    def test_workspace_image_is_readable(self) -> None:
        legal = self.workspace / "docs" / "shot.png"
        legal.parent.mkdir()
        legal.write_bytes(_PNG_BYTES)
        self.assertIsNotNone(self._resolve(str(legal)))

    def test_legacy_workspace_cache_image_of_current_project_is_readable(self) -> None:
        legacy = self.workspace / ".stabledge" / ".cache" / "image" / "paste-1.png"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(_PNG_BYTES)
        self.assertIsNotNone(self._resolve(str(legacy)))

    @unittest.skipUnless(_IS_WINDOWS, "仅 Windows 有 \\\\?\\ 扩展前缀")
    def test_extended_length_prefix_from_host_is_accepted(self) -> None:
        legal = self.conv / "thread-1" / "in" / "tf-2.png"
        legal.write_bytes(_PNG_BYTES)
        self.assertIsNotNone(self._resolve("\\\\?\\" + str(legal)))


class RejectedPathTests(_GuardCase):
    def test_absolute_path_outside_roots_is_rejected(self) -> None:
        self.assertIsNone(guard.resolve_allowed_image_path(str(self.secret)))
        self.assertIsNone(self._resolve(str(self.secret)))
        self.assertEqual(guard.rejection_reason(str(self.secret), not_a_file="nf"), guard.SKIP_OUTSIDE_SCOPE)

    def test_dotdot_escape_is_rejected(self) -> None:
        escape = str(self.conv / "thread-1" / "in" / ".." / ".." / ".." / ".." / "outside" / "secret.png")
        self.assertTrue(os.path.isfile(escape))
        self.assertFalse(guard.image_path_in_scope(escape))
        self.assertIsNone(self._resolve(escape))

    def test_root_prefix_sibling_is_rejected(self) -> None:
        sibling = self.conv.parent / (self.conv.name + "-evil")
        sibling.mkdir()
        (sibling / "a.png").write_bytes(_PNG_BYTES)
        self.assertIsNone(self._resolve(str(sibling / "a.png")))

    def test_empty_and_blank_path_are_rejected(self) -> None:
        for raw in ("", "   "):
            self.assertIsNone(guard.resolve_allowed_image_path(raw))
            self.assertIsNone(self._resolve(raw))

    def test_directory_inside_root_is_rejected(self) -> None:
        self.assertIsNone(guard.resolve_allowed_image_path(str(self.conv / "thread-1" / "in")))

    def test_unpushed_scope_fails_closed(self) -> None:
        legal = self.conv / "thread-1" / "in" / "tf-3.png"
        legal.write_bytes(_PNG_BYTES)
        config.conversations_dir = config.workspace_root = ""
        self.assertEqual(guard.allowed_image_roots(), [])
        self.assertIsNone(self._resolve(str(legal)))

    def test_rejection_log_has_code_but_no_path(self) -> None:
        with self.assertLogs(guard.logger, level="WARNING") as captured:
            guard.resolve_allowed_image_path(str(self.secret))
        joined = "\n".join(captured.output)
        self.assertIn(guard.IMAGE_PATH_OUTSIDE_SCOPE, joined)
        self.assertNotIn(str(self.secret), joined)

    @unittest.skipIf(_IS_WINDOWS, _SYMLINK_SKIP_REASON)
    def test_symlink_escape_is_rejected(self) -> None:
        link = self.conv / "thread-1" / "in" / "link.png"
        link.symlink_to(self.secret)
        self.assertIsNone(self._resolve(str(link)))

    @unittest.skipIf(_IS_WINDOWS, _SYMLINK_SKIP_REASON)
    def test_symlinked_directory_escape_is_rejected(self) -> None:
        link_dir = self.conv / "thread-1" / "in" / "dir-link"
        link_dir.symlink_to(self.outside, target_is_directory=True)
        self.assertIsNone(self._resolve(str(link_dir / "secret.png")))

    @unittest.skipUnless(_IS_WINDOWS, "junction 仅 Windows 支持")
    def test_junction_escape_is_rejected(self) -> None:
        junction = self.conv / "thread-1" / "in" / "junc"
        created = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(junction), str(self.outside)],
            capture_output=True,
            check=False,
        )
        if created.returncode != 0:
            self.skipTest("mklink /J 不可用")
        try:
            self.assertTrue((junction / "secret.png").is_file())
            self.assertIsNone(self._resolve(str(junction / "secret.png")))
        finally:
            os.rmdir(junction)


class WorktreeRootTests(_GuardCase):
    """子代理沙箱池与会话级工作树：从下发的 user_root 推出 worktrees 根，只放行其子目录。"""

    def setUp(self) -> None:
        super().setUp()
        self.user_root = self.conv.parent
        config.user_root = str(self.user_root)
        self.worktrees = self.user_root / guard.WORKTREES_DIRNAME
        self.slot = self.worktrees / "sandboxes" / "004cede34d69fdef" / "3"
        self.session = self.worktrees / "a1b2c3d4e5f6"
        for directory in (self.slot / "shots", self.session):
            directory.mkdir(parents=True)

    def _write(self, path: Path) -> str:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(_PNG_BYTES)
        return str(path)

    def test_sandbox_pool_image_is_readable(self) -> None:
        self.assertIsNotNone(self._resolve(self._write(self.slot / "shots" / "shot.png")))

    def test_session_worktree_image_is_readable(self) -> None:
        self.assertIsNotNone(self._resolve(self._write(self.session / "docs" / "a.png")))

    def test_worktree_metadata_file_is_rejected(self) -> None:
        meta = self._write(self.worktrees / "a1b2c3d4e5f6.json")
        self.assertIsNone(guard.resolve_allowed_image_path(meta))
        self.assertEqual(guard.rejection_reason(meta, not_a_file="nf"), guard.SKIP_OUTSIDE_SCOPE)

    def test_user_root_siblings_of_worktrees_are_rejected(self) -> None:
        for sibling in ("credentials", "db", "cache", "worktrees-evil"):
            path = self._write(self.user_root / sibling / "x.png")
            self.assertIsNone(self._resolve(path), sibling)
        self.assertIsNone(self._resolve(self._write(self.user_root / "user.db")))

    def test_dotdot_escape_from_worktree_subdir_is_rejected(self) -> None:
        secret = self._write(self.user_root / "credentials" / "k.png")
        escape = str(self.slot / ".." / ".." / ".." / ".." / "credentials" / "k.png")
        self.assertTrue(os.path.isfile(escape))
        self.assertEqual(Path(escape).resolve(), Path(secret).resolve())
        self.assertFalse(guard.image_path_in_scope(escape))
        self.assertIsNone(self._resolve(escape))

    def test_worktrees_root_requires_pushed_user_root(self) -> None:
        image = self._write(self.slot / "shots" / "late.png")
        config.user_root = ""
        self.assertIsNone(guard.worktrees_root())
        self.assertIsNone(self._resolve(image))

    @unittest.skipUnless(_IS_WINDOWS, "junction 仅 Windows 支持")
    def test_junction_inside_worktree_escaping_out_is_rejected(self) -> None:
        junction = self.session / "junc"
        self._write(self.user_root / "credentials" / "j.png")
        created = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(junction), str(self.user_root / "credentials")],
            capture_output=True,
            check=False,
        )
        if created.returncode != 0:
            self.skipTest("mklink /J 不可用")
        try:
            self.assertIsNone(self._resolve(str(junction / "j.png")))
        finally:
            os.rmdir(junction)


class ThreadWorkspaceRootTests(_GuardCase):
    """本对话的工作目录不是进程级活动项目时（多窗口 / 后台对话），生图存进去的图也要读得到。"""

    def setUp(self) -> None:
        super().setUp()
        self.other_project = self.outside.parent / "other-project"
        self.image = self.other_project / "generated-images" / "creative-image-t-1.png"
        self.image.parent.mkdir(parents=True)
        self.image.write_bytes(_PNG_BYTES)

    def _resolve_in_thread(self, scope: dict) -> str | None:
        token = current_scope_snapshot.set(scope)
        try:
            return self._resolve(str(self.image))
        finally:
            current_scope_snapshot.reset(token)

    def test_image_in_thread_working_directory_is_readable(self) -> None:
        scope = {"workspace_kind": "local", "default_cwd": str(self.other_project)}
        self.assertIsNotNone(self._resolve_in_thread(scope))

    def test_session_worktree_project_root_is_readable(self) -> None:
        scope = {"default_cwd": "", "worktree": {"branch": "b", "project_root": str(self.other_project)}}
        self.assertIsNotNone(self._resolve_in_thread(scope))

    def test_without_request_scope_image_stays_rejected(self) -> None:
        self.assertIsNone(self._resolve(str(self.image)))

    def test_ssh_thread_working_directory_is_not_a_local_root(self) -> None:
        scope = {"workspace_kind": "ssh", "default_cwd": str(self.other_project)}
        self.assertIsNone(self._resolve_in_thread(scope))

    def test_working_directory_containing_user_root_is_not_a_root(self) -> None:
        config.user_root = str(self.conv.parent)
        scope = {"workspace_kind": "local", "default_cwd": str(self.conv.parent.parent)}
        token = current_scope_snapshot.set(scope)
        try:
            self.assertEqual(guard.thread_workspace_roots(), [])
            self.assertIsNone(self._resolve(str(self.secret)))
        finally:
            current_scope_snapshot.reset(token)


if __name__ == "__main__":
    unittest.main()
