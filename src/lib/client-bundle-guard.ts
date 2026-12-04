/**
 * Scans the production client build for server-only leaks.
 * Server output under .vercel/output/functions is not a client chunk.
 */

export const CLIENT_SECRET_ENV_NAMES = [
  "ARCHER_WRITE_TOKEN",
  "COCO_DRAFT_WEBHOOK_HEADER",
  "COCO_DRAFT_WEBHOOK_KEY",
  "COCO_DRAFT_WEBHOOK_URL",
  "CRON_SECRET",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GOOGLE_SA_KEY",
  "GOOGLE_TOKEN_ENC_KEY",
  "HUNTER_ALARM_WEBHOOK_KEY",
  "HUNTER_ALARM_WEBHOOK_URL",
  "HUNTER_CARDS_TOKEN",
  "HUNTER_READ_TOKEN",
  "HUNTER_UNSUBSCRIBE_KEY_RING",
  "HUNTER_WRITE_TOKEN",
  "HUNTER_WRITE_TOKEN_PREVIOUS",
  "KV_REST_API_TOKEN",
  "KV_REST_API_URL",
  "REPLY_WATCHER_WRITE_TOKEN",
  "RESEND_API_KEY",
  "STAFF_PASSWORD",
  "STAFF_SESSION_SECRET",
  "UPSTASH_REDIS_REST_TOKEN",
  "UPSTASH_REDIS_REST_URL",
  "XAI_API_KEY",
] as const;

const NODE_BUILTINS =
  "async_hooks|buffer|child_process|crypto|dns|events|fs|https?|http2|module|net|os|path|querystring|stream|tls|url|util|worker_threads|zlib";

/** An import or require of a Node builtin. A quoted word such as "path" is not one. */
const NODE_SPECIFIER = new RegExp(
  `(?<=(?:from|import|require)\\s*\\(?\\s*)["'](?:node:)?(?:${NODE_BUILTINS})["']`,
  "g",
);

export type ClientBundleHit = {
  file: string;
  kind: "buffer" | "node" | "secret";
  detail: string;
};

function isClientScript(path: string) {
  return /\.(?:js|mjs|cjs)$/.test(path) && !path.endsWith(".map");
}

/** Buffer uses that throw in a browser. `typeof Buffer` and `n.Buffer` do not. A string that mentions Buffer does not. */
export function unguardedBufferSpans(source: string) {
  const hits: string[] = [];
  const pattern = /(?<![\w$.])(?:Buffer\.(?:from|allocUnsafe|alloc|concat|isBuffer)|new Buffer)\b/g;
  for (const match of source.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (source.slice(Math.max(0, start - 7), start) === "typeof ") continue;
    const behind = source.slice(Math.max(0, start - 180), start);
    if (behind.includes("typeof Buffer")) continue;
    hits.push(source.slice(Math.max(0, start - 48), Math.min(source.length, start + 48)).replace(/\s+/g, " "));
  }
  return hits;
}

export function clientBundleHits(files: Array<{ path: string; text: string }>): ClientBundleHit[] {
  const hits: ClientBundleHit[] = [];
  for (const file of files) {
    if (!isClientScript(file.path)) continue;
    for (const detail of unguardedBufferSpans(file.text)) {
      hits.push({ file: file.path, kind: "buffer", detail });
    }
    for (const match of file.text.matchAll(NODE_SPECIFIER)) {
      hits.push({ file: file.path, kind: "node", detail: match[0] });
    }
    for (const name of CLIENT_SECRET_ENV_NAMES) {
      const pattern = new RegExp(`(?:process\\.env(?:\\.${name}\\b|\\[["']${name}["']\\])|(?<![\\w$])\\.${name}\\b)`);
      if (pattern.test(file.text)) hits.push({ file: file.path, kind: "secret", detail: name });
    }
  }
  return hits;
}
