"""`image_payload_store.py` 单测：压缩规范、缓存复用、对照组落库、容错回退。

覆盖计划验收口径：

- 长边 > 1920 会被缩放；
- 编码后 base64 ≤ `IMAGE_MAX_B64_BYTES`（5MB）；
- 输出 `data:image/jpeg;base64,...`；
- 超预算（patch 极小上限）→ 跳过该图并记 `skipped` / `over_budget`；
- 同一图片二次发送命中缓存，不重复压缩；
- `llm_image_payload` 记录原图 → base64 文件的映射；
- 无 PIL / 坏图回退保留原始字节与原 mime；
- 未下发 scope（合法图片根皆空）时 fail-closed 拒读（Q161⑧）。
"""

from __future__ import annotations

import base64
import io
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.agent.context.usage_log import USAGE_DB_FILE
from app.api.agent import image_payload_store as store
from app.api.agent.contracts import ImageAttachment
from app.config import config


def _make_png(
    path: Path,
    *,
    size: tuple[int, int],
    color: tuple[int, int, int] = (123, 45, 67),
) -> None:
    from PIL import Image

    Image.new("RGB", size, color).save(path, format="PNG")


def _decode_jpeg_size(data_url: str) -> tuple[int, int]:
    from PIL import Image

    b64 = data_url.split(",", 1)[1]
    return Image.open(io.BytesIO(base64.b64decode(b64))).size


class _ScopedTempCase(unittest.TestCase):
    """每个用例独立的临时 user_root，避免污染真实持久化目录。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmp.name)
        self._saved = (config.user_root, config.cache_dir, config.conversations_dir)
        config.user_root = config.cache_dir = config.conversations_dir = str(self.tmp_path)

    def tearDown(self) -> None:
        config.user_root, config.cache_dir, config.conversations_dir = self._saved
        self._tmp.cleanup()

    def _att(self, path: Path, mime: str = "image/png") -> ImageAttachment:
        return ImageAttachment(path=str(path), name=path.name, mime_type=mime)

    def _query_rows(self) -> list[sqlite3.Row]:
        db_path = self.tmp_path / USAGE_DB_FILE
        if not db_path.is_file():
            return []
        conn = sqlite3.connect(str(db_path))
        try:
            conn.row_factory = sqlite3.Row
            return conn.execute(f"SELECT * FROM {store.IMAGE_PAYLOAD_TABLE} ORDER BY id").fetchall()
        finally:
            conn.close()


class CompressionSpecTests(_ScopedTempCase):
    def test_long_edge_downscaled_to_1920(self) -> None:
        png = self.tmp_path / "wide.png"
        _make_png(png, size=(4000, 200))

        data_url = store.resolve_image_data_url(self._att(png), thread_id="t1")

        self.assertIsNotNone(data_url)
        assert data_url is not None
        self.assertTrue(data_url.startswith("data:image/jpeg;base64,"))
        w, h = _decode_jpeg_size(data_url)
        self.assertLessEqual(max(w, h), store.IMAGE_MAX_LONG_EDGE)

    def test_base64_within_budget(self) -> None:
        png = self.tmp_path / "photo.png"
        _make_png(png, size=(1920, 1080))

        data_url = store.resolve_image_data_url(self._att(png), thread_id="t1")

        self.assertIsNotNone(data_url)
        assert data_url is not None
        b64 = data_url.split(",", 1)[1]
        self.assertLessEqual(len(b64), store.IMAGE_MAX_B64_BYTES)

    def test_over_budget_is_skipped_and_recorded(self) -> None:
        png = self.tmp_path / "small.png"
        _make_png(png, size=(64, 64))

        # 把单图上限压到极小，任何编码都命不中 → 跳过并记 over_budget。
        with patch.object(store, "IMAGE_MAX_B64_BYTES", 10):
            data_url = store.resolve_image_data_url(self._att(png), thread_id="t1")

        self.assertIsNone(data_url)
        rows = self._query_rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["status"], store.STATUS_SKIPPED)
        self.assertEqual(rows[0]["skip_reason"], store.SKIP_OVER_BUDGET)


class CacheReuseTests(_ScopedTempCase):
    def test_second_call_hits_cache_without_recompress(self) -> None:
        png = self.tmp_path / "img.png"
        _make_png(png, size=(128, 128))
        att = self._att(png)

        first = store.resolve_image_data_url(att, thread_id="t1")
        self.assertIsNotNone(first)

        # 缓存命中路径不应再触碰编码函数：patch 成抛错来证明没被调用。
        def _boom(*_a, **_k):
            raise AssertionError("should not re-encode on cache hit")

        with patch.object(store, "_encode_image_bytes", _boom):
            second = store.resolve_image_data_url(att, thread_id="t1")

        self.assertEqual(first, second)

    def test_cache_file_written_under_thread_dir(self) -> None:
        png = self.tmp_path / "img.png"
        _make_png(png, size=(48, 48))

        store.resolve_image_data_url(self._att(png), thread_id="threadX")

        cache_dir = self.tmp_path / store.IMAGE_CACHE_DIRNAME / "threadX"
        cached = list(cache_dir.glob(f"*{store.B64_FILE_SUFFIX}"))
        self.assertEqual(len(cached), 1)
        self.assertTrue(cached[0].read_text(encoding="ascii").startswith("data:image/jpeg;base64,"))

    def test_reload_recovers_payload_after_original_file_disappears(self) -> None:
        png = self.tmp_path / "transient.png"
        _make_png(png, size=(64, 64))
        att = self._att(png)

        first = store.resolve_image_data_url(att, thread_id="reload-thread")
        png.unlink()
        recovered = store.resolve_image_data_url(att, thread_id="reload-thread")

        self.assertIsNotNone(first)
        self.assertEqual(recovered, first)

    def test_modified_managed_file_still_uses_first_encoded_payload(self) -> None:
        png = self.tmp_path / "immutable.png"
        _make_png(png, size=(64, 64), color=(255, 0, 0))
        att = self._att(png)

        first = store.resolve_image_data_url(att, thread_id="stable-thread")
        _make_png(png, size=(64, 64), color=(0, 0, 255))

        with patch.object(
            store,
            "_encode_image_bytes",
            side_effect=AssertionError("historical attachment must not be re-encoded"),
        ):
            repeated = store.resolve_image_data_url(att, thread_id="stable-thread")

        self.assertEqual(repeated, first)
        self.assertEqual(len(self._query_rows()), 1)

    def test_same_name_on_distinct_managed_paths_keeps_distinct_payloads(self) -> None:
        first_dir = self.tmp_path / "turn-1"
        second_dir = self.tmp_path / "turn-2"
        first_dir.mkdir()
        second_dir.mkdir()
        first_path = first_dir / "image.png"
        second_path = second_dir / "image.png"
        _make_png(first_path, size=(64, 64), color=(255, 0, 0))
        _make_png(second_path, size=(64, 64), color=(0, 0, 255))

        first = store.resolve_image_data_url(self._att(first_path), thread_id="same-name")
        second = store.resolve_image_data_url(self._att(second_path), thread_id="same-name")

        self.assertNotEqual(first, second)
        rows = self._query_rows()
        self.assertEqual([row["source_path"] for row in rows], [str(first_path), str(second_path)])

    def test_cache_read_failure_log_does_not_expose_absolute_cache_path(self) -> None:
        png = self.tmp_path / "gone.png"
        _make_png(png, size=(32, 32))
        att = self._att(png)
        store.resolve_image_data_url(att, thread_id="redacted-log")
        cache_files = list((self.tmp_path / store.IMAGE_CACHE_DIRNAME).rglob("*.b64"))
        self.assertEqual(len(cache_files), 1)
        cache_files[0].unlink()
        png.unlink()

        with self.assertLogs(store.logger, level="DEBUG") as captured:
            store.resolve_image_data_url(att, thread_id="redacted-log")

        self.assertNotIn(str(cache_files[0]), "\n".join(captured.output))


class AuditMappingTests(_ScopedTempCase):
    def test_records_source_to_base64_mapping(self) -> None:
        png = self.tmp_path / "audit.png"
        _make_png(png, size=(100, 100))

        store.resolve_image_data_url(self._att(png), thread_id="tA", stream_id="sA", model_key="gpt-x")

        rows = self._query_rows()
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["status"], store.STATUS_OK)
        self.assertEqual(row["thread_id"], "tA")
        self.assertEqual(row["stream_id"], "sA")
        self.assertEqual(row["model_key"], "gpt-x")
        self.assertEqual(row["source_path"], str(png))
        self.assertTrue(row["source_sha256"])
        self.assertGreater(row["source_size_bytes"], 0)
        self.assertEqual(row["encoded_mime"], "image/jpeg")
        self.assertGreater(row["base64_size_bytes"], 0)
        # base64 正文绝不入库——只存文件路径，且该文件确实存在。
        self.assertTrue(row["base64_path"])
        self.assertTrue(Path(row["base64_path"]).is_file())

    def test_missing_file_records_skip(self) -> None:
        att = ImageAttachment(path="no-such-file.png", name="x.png", mime_type="image/png")

        result = store.resolve_image_data_url(att, thread_id="tA")

        self.assertIsNone(result)
        rows = self._query_rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["status"], store.STATUS_SKIPPED)
        self.assertEqual(rows[0]["skip_reason"], store.SKIP_NOT_A_FILE)


class FallbackTests(_ScopedTempCase):
    def test_corrupt_image_falls_back_to_raw_bytes(self) -> None:
        broken = self.tmp_path / "broken.png"
        broken.write_bytes(b"definitely-not-a-png")

        data_url = store.resolve_image_data_url(self._att(broken), thread_id="t1")

        self.assertIsNotNone(data_url)
        assert data_url is not None
        # fallback 保留原 mime，并还原原始字节。
        self.assertTrue(data_url.startswith("data:image/png;base64,"))
        b64 = data_url.split(",", 1)[1]
        self.assertEqual(base64.b64decode(b64), b"definitely-not-a-png")

    def test_pil_import_failure_falls_back(self) -> None:
        raw = self.tmp_path / "raw.png"
        raw.write_bytes(b"\x89PNG\r\n\x1a\nfake")

        saved_pil = sys.modules.get("PIL")
        sys.modules["PIL"] = None  # type: ignore[assignment]
        try:
            data_url = store.resolve_image_data_url(self._att(raw), thread_id="t1")
        finally:
            if saved_pil is not None:
                sys.modules["PIL"] = saved_pil
            else:
                sys.modules.pop("PIL", None)

        self.assertIsNotNone(data_url)
        assert data_url is not None
        self.assertTrue(data_url.startswith("data:image/png;base64,"))


class NoScopeTests(unittest.TestCase):
    """未下发 scope（合法图片根皆空）时 fail-closed：不读原图、不落盘 / 入库（Q161⑧）。"""

    def setUp(self) -> None:
        self._saved = (config.user_root, config.cache_dir, config.conversations_dir, config.workspace_root)
        config.user_root = config.cache_dir = config.conversations_dir = config.workspace_root = ""

    def tearDown(self) -> None:
        config.user_root, config.cache_dir, config.conversations_dir, config.workspace_root = self._saved

    def test_unscoped_read_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            png = Path(tmp) / "x.png"
            _make_png(png, size=(32, 32))

            data_url = store.resolve_image_data_url(
                ImageAttachment(path=str(png), name="x.png", mime_type="image/png"),
                thread_id="t1",
            )

        self.assertIsNone(data_url)


class ImageBlockFromDataUrlTests(unittest.TestCase):
    """统一接口 image block 转换：data URL / http(s) / 越界 media_type / 非法输入。"""

    def test_base64_data_url_becomes_anthropic_image_block(self) -> None:
        data_url = "data:image/jpeg;base64,QUJD"
        block = store.image_block_from_data_url(data_url)
        self.assertEqual(
            block,
            {
                "type": "image",
                "source": {"type": "base64", "media_type": "image/jpeg", "data": "QUJD"},
            },
        )

    def test_png_media_type_preserved(self) -> None:
        block = store.image_block_from_data_url("data:image/png;base64,QUJD")
        assert block is not None
        self.assertEqual(block["source"]["media_type"], "image/png")

    def test_out_of_range_media_type_yields_no_block(self) -> None:
        # image/bmp 不在统一接口允许集合内：不产出 image block，绝不改写成 image/jpeg 冒充
        self.assertIsNone(store.image_block_from_data_url("data:image/bmp;base64,QUJD"))
        self.assertIsNone(store.image_block_from_data_url("data:image/svg+xml;base64,QUJD"))

    def test_remote_url_becomes_url_source(self) -> None:
        block = store.image_block_from_data_url("https://example.com/a.png")
        self.assertEqual(
            block,
            {"type": "image", "source": {"type": "url", "url": "https://example.com/a.png"}},
        )

    def test_empty_or_invalid_returns_none(self) -> None:
        self.assertIsNone(store.image_block_from_data_url(""))
        self.assertIsNone(store.image_block_from_data_url("not-a-data-url"))

    def test_never_emits_image_url_type(self) -> None:
        # 统一接口不认 OpenAI image_url；确保转换产物绝不出现该 key/type
        block = store.image_block_from_data_url("data:image/webp;base64,QUJD")
        assert block is not None
        self.assertEqual(block["type"], "image")
        self.assertNotIn("image_url", block)


if __name__ == "__main__":
    unittest.main()
