/**
 * SET NX EX and compare-and-delete for test clients.
 * NX refuses only while the key is present and its TTL has not elapsed.
 * A compare-and-delete removes the key only when the stored value is the caller's token.
 */

export function redisLockStore(values: Map<string, unknown>, now: () => number = Date.now) {
  const expiresAt = new Map<string, number>();

  function drop(key: string) {
    const until = expiresAt.get(key);
    if (until != null && now() >= until) {
      values.delete(key);
      expiresAt.delete(key);
    }
  }

  return {
    /** True when the key is present and its TTL has not elapsed. */
    unexpired(key: string) {
      drop(key);
      return values.has(key);
    },
    keep(key: string, opts?: { ex?: number }) {
      if (typeof opts?.ex === "number") expiresAt.set(key, now() + opts.ex * 1000);
      else expiresAt.delete(key);
    },
    /** 1 when this token owned the key. 0 when it did not, or the key had expired. */
    release(keys: readonly string[], args: readonly string[]) {
      const key = keys[0] ?? "";
      drop(key);
      if (!values.has(key) || values.get(key) !== args[0]) return 0;
      values.delete(key);
      expiresAt.delete(key);
      return 1;
    },
  };
}
