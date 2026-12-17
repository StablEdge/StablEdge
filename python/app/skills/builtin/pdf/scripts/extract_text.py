"""Extract text from a PDF file, with quality detection.

Usage:
    python extract_text.py <pdf_path> [--pages 1-5]
"""

import argparse
import json
import os
import re
import sys


def _detect_garbled(text: str) -> bool:
    readable_re = re.compile(
        r"[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef"
        r"a-zA-Z0-9"
        r"\s,.!?;:'\"\-()\[\]{}/\\@#$%&*+=<>~`"
        r"\u00c0-\u024f\u0400-\u04ff"
        r"\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af"
        r"]"
    )
    stripped = re.sub(r"\s+", "", text)
    if len(stripped) < 20:
        return False
    readable = len(readable_re.findall(stripped))
    return readable / len(stripped) < 0.4


# pdfium raw text -> the shape the previous backend produced: LF line breaks, "-" for the
# line-break hyphen pdfium marks as U+0002, and spaces instead of the tabs some PDFs yield.
TEXT_REPLACEMENTS = (("\r\n", "\n"), ("\r", "\n"), ("\x02", "-"), ("\t", " "))


def _page_text(page) -> str:
    textpage = page.get_textpage()
    try:
        text = textpage.get_text_bounded()
    finally:
        textpage.close()
    for old, new in TEXT_REPLACEMENTS:
        text = text.replace(old, new)
    return text


def extract(pdf_path: str, pages: str = ""):
    try:
        import pypdfium2 as pdfium
        import pypdfium2.raw as pdfium_raw
    except ImportError:
        print("Error: pypdfium2 not installed. Run: pip install pypdfium2")
        sys.exit(1)

    doc = pdfium.PdfDocument(pdf_path)
    total = len(doc)

    if pages:
        indices = []
        for part in re.split(r"[,;]\s*", pages.strip()):
            m = re.match(r"^(\d+)\s*[-–]\s*(\d+)$", part.strip())
            if m:
                for p in range(int(m.group(1)), int(m.group(2)) + 1):
                    if 1 <= p <= total:
                        indices.append(p - 1)
            elif part.strip().isdigit():
                p = int(part.strip())
                if 1 <= p <= total:
                    indices.append(p - 1)
    else:
        indices = list(range(total))

    results = []
    for idx in indices:
        page = doc[idx]
        text = _page_text(page).strip()
        has_images = next(iter(page.get_objects(filter=[pdfium_raw.FPDF_PAGEOBJ_IMAGE])), None) is not None
        page.close()
        garbled = _detect_garbled(text) if text else False
        results.append({
            "page": idx + 1,
            "chars": len(text),
            "has_images": has_images,
            "is_garbled": garbled,
            "text": text,
        })

    doc.close()

    profile = {
        "file": os.path.basename(pdf_path),
        "total_pages": total,
        "extracted_pages": len(results),
        "pages": [{k: v for k, v in r.items() if k != "text"} for r in results],
    }

    print(json.dumps(profile, ensure_ascii=False, indent=2))
    print("\n---\n")
    for r in results:
        print(f"=== Page {r['page']}/{total} ===")
        print(r["text"] or "(empty)")
        print()

    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Extract text from PDF")
    parser.add_argument("pdf_path", help="Path to the PDF file")
    parser.add_argument("--pages", default="", help="Page range, e.g. '1-3' or '1,3,5'")
    args = parser.parse_args()
    extract(args.pdf_path, args.pages)
