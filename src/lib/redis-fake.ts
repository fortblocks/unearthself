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
    /**
     * 1 when this token still holds the lock, and the book key is set.
     * 0 when the token does not match, or the lock has expired.
     * The book is stored parsed, matching Upstash REST, which parses JSON on GET.
     */
    writeIfHeld(keys: readonly string[], args: readonly string[]) {
      const lockKey = keys[0] ?? "";
      drop(lockKey);
      if (!values.has(lockKey) || values.get(lockKey) !== args[0]) return 0;
      const bookKey = keys[1] ?? "";
      values.set(bookKey, JSON.parse(args[1] ?? "null") as unknown);
      return 1;
    },
  };
}

/** Test redis.eval routes the consent fence to writeIfHeld and every other script to release. */
export function evalBookScript(
  script: string,
  keys: readonly string[],
  args: readonly string[],
  lock: ReturnType<typeof redisLockStore>,
) {
  if (script.includes("consent-fence")) return lock.writeIfHeld(keys, args);
  return lock.release(keys, args);
}
