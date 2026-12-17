"""Convert PDF pages to PNG images using pypdfium2.

Usage:
    python convert_pdf_to_images.py <pdf_path> [output_dir] [--dpi 150]
"""

import argparse
import os
import sys

# PDF user space is 1/72 inch; pypdfium2 renders by scale factor, not DPI.
POINTS_PER_INCH = 72


def convert(pdf_path: str, output_dir: str, dpi: int = 150):
    try:
        import pypdfium2 as pdfium
    except ImportError:
        print("Error: pypdfium2 not installed. Run: pip install pypdfium2")
        sys.exit(1)

    os.makedirs(output_dir, exist_ok=True)
    doc = pdfium.PdfDocument(pdf_path)
    paths = []

    for i, page in enumerate(doc):
        bitmap = page.render(scale=dpi / POINTS_PER_INCH)
        image = bitmap.to_pil()
        out = os.path.join(output_dir, f"page_{i + 1}.png")
        image.save(out)
        paths.append(out)
        print(f"Saved: {out} ({image.width}x{image.height})")
        bitmap.close()
        page.close()

    doc.close()
    print(f"\nConverted {len(paths)} pages to {output_dir}")
    return paths


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Convert PDF to PNG images")
    parser.add_argument("pdf_path", help="Path to the PDF file")
    parser.add_argument("output_dir", nargs="?", default=None, help="Output directory (default: <pdf_name>_images)")
    parser.add_argument("--dpi", type=int, default=150, help="Resolution (default: 150)")
    args = parser.parse_args()

    if args.output_dir is None:
        base = os.path.splitext(os.path.basename(args.pdf_path))[0]
        args.output_dir = os.path.join(os.path.dirname(args.pdf_path) or ".", f"{base}_images")

    convert(args.pdf_path, args.output_dir, args.dpi)
