/** 任一名字里包含关键词（忽略大小写）；关键词为空时都算匹配。 */
export function matchesSearch(query: string, ...names: (string | null | undefined)[]): boolean {
  const q = query.trim().toLowerCase();
  return !q || names.some((name) => name?.toLowerCase().includes(q));
}
