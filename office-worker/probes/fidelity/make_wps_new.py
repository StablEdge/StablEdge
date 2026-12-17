"""用 WPS COM 新建文档并另存为 docx，看 WPS 默认写出什么：python make_wps_new.py <样例目录>

只用自己新起的 WPS 实例（OfficeSession 保证），只保存这份新建文档到样例目录，然后追加到 samples.json
（external=true，gen_samples 重生成时保留）。正文只用默认样式直接输入，不改任何 WPS 选项。
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent / "gen"))

from corpus import cn, mixed
from office_com import OfficeSession

NAME = "s3_wps_new"
WD_FORMAT_XML_DOCUMENT = 12
EN_LINE = "Plain English paragraph typed into a new WPS document with default formatting."


def main() -> None:
    out = Path(sys.argv[1])
    target = out / f"{NAME}.docx"
    session = OfficeSession("wps")
    try:
        doc = session.app.Documents.Add()
        session.docs.append(doc)
        texts = [cn(i) for i in range(6)] + [mixed(i) for i in range(4)] + [EN_LINE]
        doc.Content.Text = "\r".join(texts)
        doc.SaveAs2(str(target), WD_FORMAT_XML_DOCUMENT)
        session.close(doc)
    finally:
        session.shutdown()
    manifest_path = out / "samples.json"
    manifest = [s for s in json.loads(manifest_path.read_text(encoding="utf-8")) if s["name"] != NAME]
    manifest.append({"name": NAME, "desc": "WPS COM 新建并另存（WPS 默认写法）", "file": target.name,
                     "review": False, "labels": None, "external": True})
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"saved {target}")


if __name__ == "__main__":
    main()
