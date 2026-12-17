/** 仓库内相对路径（只用于展示；宿主接口一律传绝对路径）。不在仓库下时原样返回。 */
export function relPath(root: string, path: string): string {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = `${norm(root)}/`;
  const target = norm(path);
  return target.toLowerCase().startsWith(base.toLowerCase()) ? target.slice(base.length) : target;
}
