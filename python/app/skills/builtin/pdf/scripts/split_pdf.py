"""Split a PDF file by page ranges.

Usage:
    python split_pdf.py <pdf_path> --pages 1-3 --output part1.pdf
    python split_pdf.py <pdf_path> --each              # one file per page
"""

import argparse
import os
import re
import sys


def split(pdf_path: str, pages: str = "", each: bool = False, output: str = ""):
    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        print("Error: pypdf not installed. Run: pip install pypdf")
        sys.exit(1)

    reader = PdfReader(pdf_path)
    total = len(reader.pages)
    base = os.path.splitext(os.path.basename(pdf_path))[0]

    if each:
        for i in range(total):
            writer = PdfWriter()
            writer.add_page(reader.pages[i])
            out = f"{base}_page_{i + 1}.pdf"
            with open(out, "wb") as f:
                writer.write(f)
            print(f"Saved: {out}")
        print(f"\nSplit into {total} files")
        return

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

    if not indices:
        print(f"No valid pages specified. PDF has {total} pages.")
        sys.exit(1)

    writer = PdfWriter()
    for idx in indices:
        writer.add_page(reader.pages[idx])

    out = output or f"{base}_extracted.pdf"
    with open(out, "wb") as f:
        writer.write(f)
    print(f"Saved {len(indices)} pages to {out}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Split PDF")
    parser.add_argument("pdf_path", help="Path to PDF")
    parser.add_argument("--pages", default="", help="Page range, e.g. '1-3'")
    parser.add_argument("--each", action="store_true", help="One file per page")
    parser.add_argument("--output", default="", help="Output filename")
    args = parser.parse_args()
    split(args.pdf_path, args.pages, args.each, args.output)
