"""PDF reading tool — text extraction with profile metadata.

PDF 解析走 `pdf_backend`（pypdfium2）；质量判定（乱码 / 水印）在 `pdf_quality`；表格与上下标的版面增强在
`pdf_layout`；页码解析在 `pdf_pages`，query 的命中上下文在 `pdf_search`。
本文件只负责单趟抽取 + profile 统计、query 检索与工具出参格式。
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from app.primitives.tools import tool
from app.tools.pdf_backend import PdfBackendMissingError, iter_pages, open_pdf, page_has_images, page_texts
from app.tools.pdf_constants import (
    PAGE_HEADER_TEMPLATE,
    PDF_POINTS_PER_INCH,
    RENDER_DPI,
    SCANNED_CHARS_PER_PAGE,
    SEARCH_MAX_MATCHES,
)
from app.tools.pdf_layout import LayoutBudget
from app.tools.pdf_pages import parse_page_range as _parse_page_range
from app.tools.pdf_quality import detect_garbled, strip_watermark_lines
from app.tools.pdf_search import match_context

#: 视觉回退指令：告诉模型怎样把页面渲染成图片（pypdfium2，与本工具同一个库）。
_RENDER_HINT = (
    "  terminal (run Python): pypdfium2.PdfDocument('{path}')[N-1]"
    ".render(scale={dpi}/{ppi}).to_pil().save('page_N.png')\n"
)


@dataclass
class _PdfProfile:
    total_pages: int
    chars: int
    chars_per_page: int
    has_images: bool
    is_scanned: bool
    is_garbled: bool


def _profile_and_extract(
    path: str,
    page_indices: list[int],
    max_chars: int = 0,
) -> tuple[_PdfProfile, str, int]:
    """Extract text and profile metadata in a single pass.

    Returns (profile, combined_text, remaining_pages).
    *remaining_pages* is >0 only when *max_chars* caused early truncation.
    """
    parts: list[str] = []
    total_chars_raw = 0
    total_chars_clean = 0
    total_chars_profile = 0
    has_images = False
    garbled_pages = 0
    pages_processed = 0
    truncated = False
    budget = LayoutBudget()

    with open_pdf(path) as doc:
        total_pages = len(doc)
        for idx, page in iter_pages(doc, page_indices):
            plain, rich = page_texts(page, budget)
            raw_stripped = plain.strip()
            total_chars_raw += len(raw_stripped)

            if raw_stripped and detect_garbled(raw_stripped):
                garbled_pages += 1

            # profile 只看旧文本，扫描件 / 近空判定与增强前一致；max_chars 预算按实际输出算
            plain_clean = strip_watermark_lines(raw_stripped).strip()
            clean_stripped = plain_clean if rich == plain else strip_watermark_lines(rich).strip()

            if max_chars > 0 and total_chars_clean + len(clean_stripped) > max_chars and pages_processed > 0:
                truncated = True
                break

            total_chars_clean += len(clean_stripped)
            total_chars_profile += len(plain_clean)
            header = PAGE_HEADER_TEMPLATE.format(page=idx + 1, total=total_pages)
            parts.append(f"{header}\n{clean_stripped}")
            pages_processed += 1

            if not has_images and page_has_images(page):
                has_images = True

    remaining = len(page_indices) - pages_processed if truncated else 0

    page_count = pages_processed if pages_processed > 0 else 1
    chars_per_page_raw = total_chars_raw // page_count if total_chars_raw else 0
    chars_per_page_clean = total_chars_profile // page_count if total_chars_profile else 0
    is_scanned = pages_processed > 0 and chars_per_page_raw < SCANNED_CHARS_PER_PAGE
    is_garbled = pages_processed > 0 and garbled_pages > page_count / 2

    profile = _PdfProfile(
        total_pages=total_pages,
        chars=total_chars_clean,
        chars_per_page=chars_per_page_clean,
        has_images=has_images,
        is_scanned=is_scanned,
        is_garbled=is_garbled,
    )
    combined = "\n\n".join(parts) if parts else ""
    return profile, combined, remaining


def _search_pdf(
    path: str,
    page_indices: list[int],
    query: str,
    max_chars: int = 0,
) -> tuple[_PdfProfile, str]:
    """Search for *query* across pages, returning matching contexts."""
    query_lower = query.lower()

    total_chars_raw = 0
    has_images = False
    garbled_pages = 0
    matches: list[str] = []
    output_chars = 0
    budget = LayoutBudget()

    with open_pdf(path) as doc:
        total_pages = len(doc)
        for idx, page in iter_pages(doc, page_indices):
            plain, rich = page_texts(page, budget)
            raw_stripped = plain.strip()
            total_chars_raw += len(raw_stripped)

            if raw_stripped and detect_garbled(raw_stripped):
                garbled_pages += 1
                continue

            clean_text = strip_watermark_lines(rich.strip())
            if not has_images and page_has_images(page):
                has_images = True

            lines = clean_text.split("\n")
            for i, line in enumerate(lines):
                if query_lower not in line.lower():
                    continue
                snippet = f"[Page {idx + 1}, Line {i + 1}]\n{match_context(lines, i)}"

                if max_chars > 0 and output_chars + len(snippet) > max_chars:
                    break
                matches.append(snippet)
                output_chars += len(snippet)

                if len(matches) >= SEARCH_MAX_MATCHES:
                    break

            if len(matches) >= SEARCH_MAX_MATCHES:
                break
            if max_chars > 0 and output_chars >= max_chars:
                break

    page_count = len(page_indices)
    chars_pp = total_chars_raw // page_count if page_count > 0 else 0
    profile = _PdfProfile(
        total_pages=total_pages,
        chars=total_chars_raw,
        chars_per_page=chars_pp,
        has_images=has_images,
        is_scanned=page_count > 0 and chars_pp < SCANNED_CHARS_PER_PAGE,
        is_garbled=page_count > 0 and garbled_pages > page_count / 2,
    )

    header = (
        f"PDF: {os.path.basename(path)} ({total_pages} pages)\n"
        f"Search: '{query}' → {len(matches)} match{'es' if len(matches) != 1 else ''}"
    )
    if not matches:
        return profile, header + "\n(no matches found)"

    body = "\n\n---\n".join(matches)
    if len(matches) >= SEARCH_MAX_MATCHES:
        body += f"\n\n[results capped at {SEARCH_MAX_MATCHES} matches]"
    return profile, header + "\n\n" + body


@tool
def pdf_read(
    path: str,
    pages: str = "",
    max_chars: int = 0,
    query: str = "",
) -> str:
    """Extract text from a PDF file. Returns text + quality profile.

    Three modes:
    - Default: extract full text (or specified pages).
    - max_chars>0: stop after ~N characters (at page boundary), report remaining pages.
      Use max_chars=500 to quickly sample a PDF for quality/garbled check.
    - query: search for a keyword, return matching lines with ±3 lines of context.
      Useful for large PDFs where full extraction is impractical.

    max_chars and query can be combined (search results capped at N chars).

    Layout: tables drawn with horizontal rules (booktabs / ruled grids) are returned as
    Markdown tables in their reading-order position. Empty cells stay as `| |`, multi-row
    headers merge into column names ("BLEU EN-DE"), a cell spanning columns sits in its
    leftmost column. In query mode a hit on a table row also shows the table header.
    Super/subscripts: `10^20`, `H_2`; braces when needed (`x^{2}y`, `h_{t+1}`);
    footnote marks (* † ‡) are kept as-is. Tables without rules or with ambiguous
    headers, and very large pages, fall back to plain text.

    If the text is unusable (scanned/garbled/empty), the output includes
    a concrete fallback instruction — follow it to read the file visually.

    When processing multiple PDFs, call pdf_read on EVERY file first,
    then follow each file's individual output instructions.

    Args:
        path: Absolute path to the PDF file.
        pages: Page range, e.g. "1-3", "5", "1,3,5". Empty = all pages.
        max_chars: Max characters of text to return (tables included). 0 = no limit.
        query: Search keyword. Returns matching contexts instead of full text.

    Returns:
        A header with page count and profile, then "=== Page N/M ===" sections
        (or search snippets); a visual fallback instruction when the text is unusable.
    """
    if not os.path.isfile(path):
        return f"PDF not found: {path}"

    if not path.lower().endswith(".pdf"):
        return f"File does not appear to be a PDF: {path}"

    try:
        with open_pdf(path) as doc:
            total_pages = len(doc)
    except PdfBackendMissingError as e:
        return str(e)
    except Exception as e:
        return f"Error opening PDF: {e}"

    if total_pages == 0:
        return "PDF has no pages."

    page_indices = _parse_page_range(pages, total_pages)
    if not page_indices:
        return f"No valid pages in range '{pages}' (PDF has {total_pages} pages)."

    # --- search mode ---
    if query and query.strip():
        try:
            profile, result = _search_pdf(path, page_indices, query.strip(), max_chars)
        except Exception as e:
            return f"Error searching PDF: {e}"
        if profile.is_garbled or profile.is_scanned:
            return (
                f"PDF: {os.path.basename(path)} ({total_pages} pages)\n"
                f"⚠ TEXT UNUSABLE — cannot search. "
                f"Render pages as images then use analyze_image."
            )
        return result

    # --- extract mode ---
    try:
        profile, text, remaining = _profile_and_extract(path, page_indices, max_chars)
    except Exception as e:
        return f"Error extracting text: {e}"

    needs_visual = profile.is_scanned or profile.is_garbled or profile.chars_per_page < SCANNED_CHARS_PER_PAGE
    basename = os.path.basename(path)

    header = (
        f"PDF: {basename} ({profile.total_pages} pages)\n"
        f"[profile: chars_per_page={profile.chars_per_page}, "
        f"has_images={str(profile.has_images).lower()}, "
        f"is_scanned={str(profile.is_scanned).lower()}, "
        f"is_garbled={str(profile.is_garbled).lower()}]"
    )

    if needs_visual:
        reason = "scanned" if profile.is_scanned else "garbled/encrypted" if profile.is_garbled else "near-empty text"
        header += (
            f"\n⚠ TEXT UNUSABLE ({reason}). "
            f"To read this file, render pages as images then use analyze_image:\n"
            + _RENDER_HINT.format(path=path, dpi=RENDER_DPI, ppi=PDF_POINTS_PER_INCH)
            + "  then: analyze_image(path='page_N.png')"
        )
        return header

    header += "\n\n"

    if not text.strip():
        return header + "(no text content extracted)"

    if remaining > 0:
        next_page = page_indices[len(page_indices) - remaining] + 1
        text += (
            f"\n\n[truncated at ~{profile.chars} chars — "
            f"{remaining} pages remaining, "
            f'use pages="{next_page}-{profile.total_pages}" to continue]'
        )

    return header + text


ALL_PDF_TOOLS = [pdf_read]
