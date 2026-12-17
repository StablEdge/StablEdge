"""生成对照台样例文档：python gen_samples.py <输出目录>。每份只测一类东西，清单写入 samples.json。

清单字段：name、desc、file、review（含修订/批注）、labels（逐段标签，特性矩阵样例才有）。
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import samples_blackbox
import samples_borders_c2a
import samples_emptyfit_c2b
import samples_features
import samples_flow_c1
import samples_font_c1
import samples_gridedge_c1f
import samples_hf_c2c
import samples_holdout2b
import samples_indent
import samples_latin_c1b
import samples_layout
import samples_markjoin_d4
import samples_marksnap_c2d
import samples_matrix
import samples_misc
import samples_mixed_c1d
import samples_pagefit_c1e
import samples_para_c1b
import samples_punct_c1
import samples_punct_c1b
import samples_punct_c1c
import samples_review
import samples_rules2b
import samples_rules2b_glue
import samples_rules2b_kern
import samples_scale_d6
import samples_sectmark_c2e
import samples_shrink_c1
import samples_snap_c1b
import samples_sources
import samples_space_c1b
import samples_tables
import samples_tables_c1
import samples_text
from ooxml_package import write_docx

MODULES = (samples_text, samples_layout, samples_review, samples_matrix, samples_features, samples_misc, samples_sources,
           samples_tables, samples_indent, samples_rules2b, samples_rules2b_kern, samples_rules2b_glue, samples_holdout2b,
           samples_tables_c1, samples_flow_c1, samples_shrink_c1, samples_punct_c1, samples_font_c1, samples_punct_c1b,
           samples_latin_c1b, samples_space_c1b, samples_snap_c1b,
           samples_para_c1b, samples_punct_c1c, samples_mixed_c1d, samples_pagefit_c1e)
MODULES += (samples_blackbox,)
MODULES += (samples_gridedge_c1f,)
MODULES += (samples_borders_c2a,)
MODULES += (samples_emptyfit_c2b,)
MODULES += (samples_hf_c2c,)
MODULES += (samples_marksnap_c2d,)
MODULES += (samples_sectmark_c2e,)
MODULES += (samples_markjoin_d4,)
MODULES += (samples_scale_d6,)


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "samples")
    out.mkdir(parents=True, exist_ok=True)
    old = out / "samples.json"
    keep = [s for s in json.loads(old.read_text(encoding="utf-8")) if s.get("external")] if old.exists() else []
    manifest = []
    for module in MODULES:
        for name, (desc, build) in module.SAMPLES.items():
            path = out / f"{name}.docx"
            kwargs = build()
            labels = kwargs.pop("labels", None)
            write_docx(str(path), **kwargs)
            manifest.append({"name": name, "desc": desc, "file": path.name, "review": name.startswith("j"), "labels": labels})
    for name, (desc, writer) in samples_sources.DIRECT.items():
        writer(str(out / f"{name}.docx"))
        manifest.append({"name": name, "desc": desc, "file": f"{name}.docx", "review": False, "labels": None})
    # make_wps_new.py 追加的样例（external）保留，避免每次重生成都要重新起 WPS。
    names = {m["name"] for m in manifest}
    manifest += [s for s in keep if s["name"] not in names]
    old.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"wrote {len(manifest)} samples to {out}")


if __name__ == "__main__":
    main()
