"""最小 demo：验证 PyInstaller onefile 里 macOS 12 兼容版 pypdfium2 能越过冻结导入器加载（保护清单 §40）。

完整 sidecar 构建很慢；改兼容逻辑或换兼容版本后，用这个几秒钟的 onefile 先验关键假设——
``sys.meta_path`` 最前的 ``CompatFinder`` 先于 PyInstaller 的冻结导入器（PYZ 里的主版本）被问到。

在 ``python/`` 下（需要 build_venv，里面有 PyInstaller 与主版本 pypdfium2）::

    build_venv/bin/python pdfium_compat_build.py stage-sidecar --out /tmp/pdfcompat-stage
    build_venv/bin/python -m PyInstaller --onefile --name pdfium-compat-demo --paths . \\
        --distpath /tmp/pdfcompat-demo/dist --workpath /tmp/pdfcompat-demo/build --specpath /tmp/pdfcompat-demo \\
        $(cat /tmp/pdfcompat-stage/pyinstaller-args.txt) scripts/pdfium_compat_frozen_demo.py
    STABLEDGE_FORCE_MACOS12_COMPAT=1 /tmp/pdfcompat-demo/dist/pdfium-compat-demo some.pdf   # → 5.11.0
    /tmp/pdfcompat-demo/dist/pdfium-compat-demo some.pdf                                    # → 主版本（13+）

在 macOS 12 真机上不设开关也应得到兼容版。输出一行 JSON。
"""

from __future__ import annotations

import json
import sys

from app.tools import pdf_backend


def main() -> int:
    texts: list[str] = []
    if len(sys.argv) > 1:
        with pdf_backend.open_pdf(sys.argv[1]) as doc:
            texts = [pdf_backend.page_text(page) for _, page in pdf_backend.iter_pages(doc, list(range(len(doc))))]
    else:
        pdf_backend._pdfium()

    import pypdfium2
    import pypdfium2_raw

    print(
        json.dumps(
            {
                "frozen": bool(getattr(sys, "frozen", False)),
                "version": pypdfium2.PYPDFIUM_INFO.version,
                "module": pypdfium2.__file__,
                "dylib": pypdfium2_raw.bindings._libs["pdfium"]._name,
                "meta_path0": repr(sys.meta_path[0]),
                "texts": texts,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
