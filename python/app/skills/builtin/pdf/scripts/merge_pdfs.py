"""Merge multiple PDF files into one.

Usage:
    python merge_pdfs.py <pdf1> <pdf2> [<pdf3> ...] --output merged.pdf
"""

import argparse
import sys


def merge(pdf_paths: list[str], output: str):
    try:
        from pypdf import PdfWriter, PdfReader
    except ImportError:
        print("Error: pypdf not installed. Run: pip install pypdf")
        sys.exit(1)

    writer = PdfWriter()
    for path in pdf_paths:
        try:
            reader = PdfReader(path)
            for page in reader.pages:
                writer.add_page(page)
            print(f"Added {len(reader.pages)} pages from {path}")
        except Exception as e:
            print(f"Error reading {path}: {e}")
            continue

    with open(output, "wb") as f:
        writer.write(f)
    print(f"\nMerged into {output} ({len(writer.pages)} pages total)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Merge PDF files")
    parser.add_argument("pdfs", nargs="+", help="PDF files to merge")
    parser.add_argument("--output", default="merged.pdf", help="Output filename")
    args = parser.parse_args()
    merge(args.pdfs, args.output)
