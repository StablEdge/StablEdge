"""Extract tables from a PDF using pdfplumber.

Usage:
    python extract_tables.py <pdf_path> [--output tables.xlsx] [--pages 1-3]
"""

import argparse
import os
import re
import sys

# One sheet per table, named like the former pandas output.
SHEET_NAME_TEMPLATE = "P{page}_T{table}"


def write_xlsx(all_tables, output: str) -> None:
    """Write each table to its own sheet: first row is the bold header, the rest are data rows.

    Mirrors what ``pandas.DataFrame(table[1:], columns=table[0]).to_excel(index=False)`` produced
    (same sheet names, header row, cell text; empty cells for ``None``) without needing pandas.
    """
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, Side

    thin = Side(style="thin")
    header_font = Font(bold=True)
    header_border = Border(left=thin, right=thin, top=thin, bottom=thin)
    header_align = Alignment(horizontal="center", vertical="top")

    workbook = Workbook()
    workbook.remove(workbook.active)
    for page_num, table_num, table in all_tables:
        sheet = workbook.create_sheet(SHEET_NAME_TEMPLATE.format(page=page_num, table=table_num))
        for row in table:
            sheet.append(list(row))
        for cell in sheet[1]:
            cell.font = header_font
            cell.border = header_border
            cell.alignment = header_align
    workbook.save(output)


def extract(pdf_path: str, output: str = "", pages: str = ""):
    try:
        import pdfplumber
    except ImportError:
        print("Error: pdfplumber not installed. Run: pip install pdfplumber")
        sys.exit(1)

    with pdfplumber.open(pdf_path) as pdf:
        total = len(pdf.pages)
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

        all_tables = []
        for idx in indices:
            page = pdf.pages[idx]
            tables = page.extract_tables()
            for j, table in enumerate(tables):
                if table:
                    print(f"Page {idx + 1}, Table {j + 1}: {len(table)} rows x {len(table[0])} cols")
                    all_tables.append((idx + 1, j + 1, table))

    if not all_tables:
        print("No tables found.")
        return

    if output and output.endswith(".xlsx"):
        try:
            write_xlsx(all_tables, output)
            print(f"\nSaved {len(all_tables)} tables to {output}")
        except ImportError:
            print("openpyxl not installed, printing to stdout instead")
            output = ""

    if not output:
        for page_num, table_num, table in all_tables:
            print(f"\n=== Page {page_num}, Table {table_num} ===")
            for row in table:
                print("\t".join(str(cell or "") for cell in row))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Extract tables from PDF")
    parser.add_argument("pdf_path", help="Path to the PDF file")
    parser.add_argument("--output", default="", help="Output xlsx path (optional)")
    parser.add_argument("--pages", default="", help="Page range")
    args = parser.parse_args()
    extract(args.pdf_path, args.output, args.pages)
