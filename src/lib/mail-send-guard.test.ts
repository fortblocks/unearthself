import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

// The Gmail sender test quotes the mail hosts to pin this allowlist. It does not send.
const ALLOW = new Set(["src/lib/enquiry.ts", "src/lib/google-gmail-sender.ts", "src/lib/google-gmail-sender.test.ts"]);

function host(parts: string[]) {
  return parts.join(".");
}

function usesGmailApi(source: string) {
  const name = ["gm", "ail"].join("");
  if (source.includes(host([name, "googleapis", "com"]))) return true;
  if (source.includes(`google.${name}`)) return true;
  if (source.includes(`${name}.users`)) return true;
  if (new RegExp(`\\.${name}\\s*\\(`).test(source)) return true;
  return false;
}

function usesResend(source: string) {
  const name = ["re", "send"].join("");
  if (source.includes(host(["api", name, "com"]))) return true;
  return new RegExp(`(?:from|require|import)\\s*\\(?\\s*["']${name}["']`).test(source);
}

function forbidden(source: string) {
  return usesGmailApi(source) || usesResend(source);
}

function sourceFiles() {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name === ".git") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) found.push(path);
    }
  };
  walk(join(root, "src"));
  walk(join(root, "scripts"));
  return found;
}

describe("mail send guard", () => {
  test("the detector matches a gmail host, a resend host, and a resend import", () => {
    const gmail = ["gm", "ail"].join("");
    const resend = ["re", "send"].join("");
    assert.equal(usesGmailApi(`fetch("https://${host([gmail, "googleapis", "com"])}/gmail/v1")`), true);
    assert.equal(usesGmailApi(`google.${gmail}("v1")`), true);
    assert.equal(usesResend(`fetch("https://${host(["api", resend, "com"])}/emails")`), true);
    assert.equal(usesResend(`import { Resend } from "${resend}"`), true);
    assert.equal(forbidden("https://fonts.googleapis.com/css2"), false);
    assert.equal(forbidden('import("googleapis")'), false);
    assert.equal(usesGmailApi(`https://www.googleapis.com/auth/${gmail}.send`), false);
    assert.equal(usesGmailApi("https://oauth2.googleapis.com/token"), false);
    assert.equal(usesGmailApi("https://www.googleapis.com/oauth2/v3/certs"), false);
  });

  test("gmail and resend stay inside the allowlist", () => {
    const hits: string[] = [];
    for (const path of sourceFiles()) {
      const rel = relative(root, path);
      if (ALLOW.has(rel)) continue;
      if (forbidden(readFileSync(path, "utf8"))) hits.push(rel);
    }
    assert.deepEqual(hits, []);
    const enquiry = readFileSync(join(root, "src/lib/enquiry.ts"), "utf8");
    assert.equal(forbidden(enquiry), true);
    assert.equal(ALLOW.has("src/lib/google-gmail-sender.ts"), true);
    assert.equal(ALLOW.has("src/lib/google-gmail-sender.test.ts"), true);
  });
});
