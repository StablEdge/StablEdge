/**
 * 定长 LRU：Map 的插入顺序即新旧顺序，读写都把键挪到末尾，超限时从头淘汰。
 */
export class LruMap<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly maxSize: number) {}

  get size(): number {
    return this.map.size;
  }

  /** 读取并标记为最近使用。 */
  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  /** 读取但不改变新旧顺序。 */
  peek(key: K): V | undefined {
    return this.map.get(key);
  }

  set(key: K, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }

  delete(key: K): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  /** 最久未用的键；空表返回 undefined。 */
  oldest(): K | undefined {
    const first = this.map.keys().next();
    return first.done ? undefined : first.value;
  }

  /** 原地替换值，不改变新旧顺序；键不存在时不做事。 */
  replace(key: K, value: V): void {
    if (this.map.has(key)) this.map.set(key, value);
  }

  /** 从最久未用到最近使用。 */
  keys(): K[] {
    return [...this.map.keys()];
  }
}
