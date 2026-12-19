"""PDF 解析后端：pypdfium2（BSD-3-Clause / Apache-2.0）的薄封装。

替换的是此前的 AGPL 许可 PDF 库（0.4.5 移除，防回归见 `app/test_pdf_license_gate.py`）。
文字抽取选 pypdfium2 而不是 pypdf，依据是替换前后的对比数据（见 0.4.5 换库报告）：
pdfium 的文本与旧库逐字一致的样本最多、扫描件判定完全一致，速度也快于纯 Python 的 pypdf。

两条使用纪律：

- **PDFium 不是线程安全的**（pypdfium2 文档"Incompatibility with Threading"）。
  知识库上传走 `asyncio.to_thread`，同步工具也会被放进线程池，所以所有调用都要
  先拿 [`PDFIUM_LOCK`]。锁粒度是"一次完整的打开-读取-关闭"，不跨文件持有。
- 文本先规范成旧实现的形态再交给调用方（LF 换行、断行连字符、词间空格，
  见 [`PDFIUM_TEXT_REPLACEMENTS`]）：下游（水印过滤、query 的逐行匹配、分块）依赖它。
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from typing import TYPE_CHECKING

from app.tools import pdfium_compat
from app.tools.pdf_constants import PDF_BACKEND_MISSING, PDFIUM_TEXT_REPLACEMENTS
from app.tools.pdf_layout import LayoutBudget, layout_text

if TYPE_CHECKING:
    import pypdfium2

logger = logging.getLogger(__name__)

#: 进程内所有 pdfium 调用的互斥锁。
PDFIUM_LOCK = threading.RLock()

_compat_checked = False


class PdfBackendMissingError(ImportError):
    """运行环境里没有 pypdfium2（通常是打包清单漏了它）。"""

    def __init__(self, detail: str = "") -> None:
        super().__init__(f"{PDF_BACKEND_MISSING} ({detail})" if detail else PDF_BACKEND_MISSING)


def _select_macos12_compat() -> None:
    """macOS 12 上在首次 import 前切到兼容版 pypdfium2（保护清单 §40，见 `pdfium_compat`）。

    只在 darwin 且 macOS < 13 时有动作；其它平台 / 版本直接返回，行为与以前一致。
    """
    global _compat_checked
    if _compat_checked:
        return
    _compat_checked = True
    if not pdfium_compat.needs_compat():
        return
    compat_dir = pdfium_compat.activate_for_frozen()
    if compat_dir:
        logger.info(
            "pypdfium2: macOS < 13, using compat %s from %s", pdfium_compat.COMPAT_PYPDFIUM2_VERSION, compat_dir
        )
    else:
        logger.warning(
            "pypdfium2: macOS < 13 but compat dir unavailable (%s); PDF parsing may fail",
            pdfium_compat.frozen_compat_dir(),
        )


def _pdfium():
    _select_macos12_compat()
    try:
        import pypdfium2
    except ImportError as e:
        raise PdfBackendMissingError(str(e)) from e
    return pypdfium2


@contextmanager
def open_pdf(source: str | bytes) -> Iterator[pypdfium2.PdfDocument]:
    """持锁打开 PDF（路径或字节），退出时关闭文档并释放锁。

    Raises:
        PdfBackendMissingError: 没装 pypdfium2。
        pypdfium2.PdfiumError: 不是合法 PDF / 需要密码。它是 `RuntimeError` 子类。
    """
    pdfium = _pdfium()
    with PDFIUM_LOCK:
        doc = pdfium.PdfDocument(source)
        try:
            yield doc
        finally:
            doc.close()


def normalize_text(text: str) -> str:
    for old, new in PDFIUM_TEXT_REPLACEMENTS:
        text = text.replace(old, new)
    return text


def page_text(page: pypdfium2.PdfPage) -> str:
    """整页文本层（按 pdfium 阅读顺序，已规范化）；无文本层时返回空串。"""
    textpage = page.get_textpage()
    try:
        return normalize_text(textpage.get_text_bounded())
    finally:
        textpage.close()


def page_texts(page: pypdfium2.PdfPage, budget: LayoutBudget) -> tuple[str, str]:
    """返回 `(旧整页文本, 版面增强文本)`，都已规范化；同一个文本层只建一次。

    旧文本给 profile（扫描件 / 乱码判定）用，保证判定与增强前一致；增强文本给模型看，
    预算用完、没有可增强内容或增强失败时与旧文本相同。
    """
    textpage = page.get_textpage()
    try:
        bounded = textpage.get_text_bounded()
        plain = normalize_text(bounded)
        if not budget.allows(textpage.count_chars()):
            return plain, plain
        try:
            enhanced = layout_text(page, textpage, bounded)
        except Exception:  # 增强失败不能让整次读取失败：退回旧输出就是"不退化"的底线
            logger.debug("PDF layout enhancement failed; using plain text", exc_info=True)
            enhanced = None
        return plain, plain if enhanced is None else normalize_text(enhanced)
    finally:
        textpage.close()


def page_has_images(page: pypdfium2.PdfPage) -> bool:
    """页面上是否画了位图（含 Form XObject 里嵌套的图片）。"""
    import pypdfium2.raw as pdfium_raw

    return next(iter(page.get_objects(filter=[pdfium_raw.FPDF_PAGEOBJ_IMAGE])), None) is not None


def iter_pages(doc: pypdfium2.PdfDocument, indices: list[int]) -> Iterator[tuple[int, pypdfium2.PdfPage]]:
    """按给定 0 基页码依次产出 `(idx, page)`，越界的跳过；每页用完即关闭。"""
    total = len(doc)
    for idx in indices:
        if idx >= total:
            continue
        page = doc[idx]
        try:
            yield idx, page
        finally:
            page.close()
