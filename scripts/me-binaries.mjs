/**
 * StablEdge Me 随包程序改名（me 分支专有）：`python build.py` 只产出团队版名字的 sidecar / connector，
 * 这里复制成 `-me` 名字供 tauri.me.conf.json 的 externalBin 使用。
 *
 * 团队版安装器（hooks.nsi）按映像名 `taskkill` agent-sidecar / channel-connector，Me 沿用同名
 * 会在装团队版时被一起杀掉；名字必须与 src-tauri/src/flavor.rs me 档的 `*_BIN_STEM` 一致
 * （check-me-flavor.mjs 会校验）。
 */
import fs from "node:fs";
import path from "node:path";

export const ME_BIN_RENAMES = Object.freeze({
  "agent-sidecar": "agent-sidecar-me",
  "channel-connector": "channel-connector-me",
});

/** 其他形态改过名的产物不能当源（`agent-sidecar-internal-…` 也以 `agent-sidecar-` 开头）。 */
const OTHER_FLAVOR_SUFFIXES = ["-internal-", "-me-"];

function isTeamArtifact(name, stem) {
  if (!name.startsWith(`${stem}-`)) return false;
  const rest = name.slice(stem.length);
  return !OTHER_FLAVOR_SUFFIXES.some((suffix) => rest.startsWith(suffix));
}

/** 团队版名字的产物较新或 Me 名字缺失时复制；返回复制过的文件名。 */
export function syncMeBinaries(root) {
  const dir = path.join(root, "src-tauri", "binaries");
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const copied = [];
  for (const [stem, meStem] of Object.entries(ME_BIN_RENAMES)) {
    const sources = names.filter((name) => isTeamArtifact(name, stem));
    if (sources.length === 0) {
      throw new Error(`src-tauri/binaries 下没有 ${stem}-<triple>，先跑 python build.py`);
    }
    for (const name of sources) {
      const from = path.join(dir, name);
      const to = path.join(dir, meStem + name.slice(stem.length));
      if (fs.existsSync(to) && fs.statSync(to).mtimeMs >= fs.statSync(from).mtimeMs) continue;
      fs.copyFileSync(from, to);
      copied.push(path.basename(to));
    }
  }
  return copied;
}
