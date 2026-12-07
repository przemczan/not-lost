export type PoolUser = "rsync" | "files";

/** Which pools an rsync run or an open file stream uses. Export and unmount are refused while one does. */
export class PoolUse {
  private readonly users = new Map<string, Map<PoolUser, number>>();

  /** Marks the pool used and returns the function that ends the use. Ending twice is harmless. */
  begin(pool: string, user: PoolUser): () => void {
    const counts = this.users.get(pool) ?? new Map<PoolUser, number>();
    counts.set(user, (counts.get(user) ?? 0) + 1);
    this.users.set(pool, counts);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const remaining = (counts.get(user) ?? 1) - 1;
      if (remaining > 0) counts.set(user, remaining);
      else counts.delete(user);
      if (counts.size === 0) this.users.delete(pool);
    };
  }

  /** The kinds of use now, empty when the pool is free. */
  usedBy(pool: string): PoolUser[] {
    return [...(this.users.get(pool)?.keys() ?? [])];
  }

  isUsed(pool: string): boolean {
    return this.users.has(pool);
  }
}
