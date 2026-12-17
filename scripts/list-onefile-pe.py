"""列出 PyInstaller onefile 里的 PE 条目并解到指定目录，供 check-bundle 逐个验签。

用法：<build venv 的 python> list-onefile-pe.py <onefile.exe> <out_dir>
stdout 最后一行是 JSON 数组 ``[{"name": 包内名, "path": 解出的文件}]``。

智能应用控制对 onefile 运行时解到 %TEMP%\\_MEIxxxx 的每个 PE 都验签，所以要验的是包里的
内容，而不是打包前 site-packages 里的文件：两者之间隔着 PyInstaller 的收集与缓存。
"""

import json
import sys
from pathlib import Path

from PyInstaller.archive.readers import CArchiveReader

PE_SUFFIXES = (".exe", ".dll", ".pyd", ".node")
#: CArchive 里的二进制条目（PKG_ITEM_BINARY）：没有 PE 扩展名的也按 MZ 头认。
TYPECODE_BINARY = "b"
MZ = b"MZ"


def main(argv: list[str]) -> int:
    exe, out_dir = argv[1], Path(argv[2])
    reader = CArchiveReader(exe)
    found = []
    for index, (name, entry) in enumerate(reader.toc.items()):
        typecode = entry[-1]
        if not name.lower().endswith(PE_SUFFIXES) and typecode != TYPECODE_BINARY:
            continue
        data = reader.extract(name)
        if not data or data[:2] != MZ:
            continue
        # 按序号起名：包内名带子目录、可能重名，验签只需要内容。
        target = out_dir / f"{index:05d}{Path(name).suffix or '.bin'}"
        target.write_bytes(data)
        found.append({"name": name, "path": str(target)})
    # 保持 ASCII：管道的 stdout 用本机代码页，非 ASCII 包内名会编码失败。
    print(json.dumps(found))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
