/**
 * Multipart/alternative letter Chris sends from his Badlands alias.
 * The footer is built here. A footer string on the input is not read.
 */

import { randomBytes } from "node:crypto";
import { isApprovedVariantId, linkVariantBrand } from "./coco-variants.ts";
import {
  FROM_ADDRESS,
  letterBodyForSend,
  OUTREACH_SIGNATORY_NAME,
  OUTREACH_SOLICITATION_LINE,
  unsubscribeHtml,
  unsubscribePlain,
} from "./hunter-outreach.ts";

/** Display name and the Badlands alias. The Gmail account is the Workspace user, not this address. */
export const HUMAN_SEND_FROM = `${OUTREACH_SIGNATORY_NAME} <${FROM_ADDRESS}>`;

export type OutreachRfc822Input = {
  cardId: string;
  touch: number;
  to: string;
  subject: string;
  /** Stored letter. A footer already in it is stripped, then the server footer is appended. */
  letter: string;
  unsubscribeUrl: string;
  inReplyTo?: string;
  references?: string;
  /** Gmail thread for a follow-up. Carried on X-Gmail-Thread-Id so the sender can pass it beside raw. */
  threadId?: string;
  /** Ignored. Client footer text is not used. */
  footer?: string;
  /** Ignored. From is always HUMAN_SEND_FROM. */
  from?: string;
  date?: Date;
  /** Approved variant id. The first "Unearth Self" in the letter is linked from VARIANT_SITE_URL. */
  variantId?: string;
};

export type RenderedOutreach = {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
};

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === '"') return "&quot;";
    return "&#39;";
  });
}

/** Links the brand name as it is written. A hostname such as unearthself.xyz is left alone. */
function linkBrand(escaped: string) {
  return escaped.replace(/(?<![/\w@.-])Unearth\s*self(?!\.[\w-])/gi, (match) => `<a href="https://unearthself.xyz">${match}</a>`);
}

function letterHtml(letter: string, footerHtml: string, variantBrand: boolean) {
  let brandLinked = false;
  const paragraphs = letter
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const escaped = escapeHtml(part);
      let linked = linkBrand(escaped);
      if (variantBrand) {
        linked = brandLinked ? escaped : linkVariantBrand(escaped, "html");
        if (linked !== escaped) brandLinked = true;
      }
      return `<p>${linked.replace(/\n/g, "<br>\n")}</p>`;
    });
  const footer = footerHtml
    .split("<br><br>")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p>${part}</p>`);
  const body = [...paragraphs, ...footer].join("\n");
  return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n</head>\n<body>\n<div style="max-width:600px">\n${body}\n</div>\n</body>\n</html>`;
}

/** Message-ID for this card and touch. A follow-up references the earlier ids. */
export function outreachMessageId(cardId: string, touch: number) {
  const safe = cardId.replace(/[^A-Za-z0-9]/g, "") || "card";
  return `<${safe}.${touch}@badlandsbootcamp.com>`;
}

function cleanHeader(value: string) {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeSubject(value: string) {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/**
 * HTML and plain text for a letter. The solicitation line and the unsubscribe link are in both.
 * OUTREACH_SEND_ENABLED is not consulted.
 */
export function renderOutreachParts(
  input: Pick<OutreachRfc822Input, "to" | "subject" | "letter" | "unsubscribeUrl" | "variantId">,
): RenderedOutreach | null {
  const link = input.unsubscribeUrl.trim();
  if (!link.startsWith("https://") || /[\s<>]/.test(link)) return null;
  const variantBrand = isApprovedVariantId(input.variantId ?? "");
  const storedLetter = letterBodyForSend(input.letter, link);
  const htmlFooter = unsubscribeHtml(link);
  const textFooter = unsubscribePlain(link);
  if (!htmlFooter.includes(OUTREACH_SOLICITATION_LINE) || !textFooter.includes(OUTREACH_SOLICITATION_LINE)) return null;
  if (!textFooter.includes(link) || !htmlFooter.includes(escapeHtml(link))) return null;
  const letter = variantBrand ? linkVariantBrand(storedLetter, "plain") : storedLetter;
  const text = letter ? `${letter}\n\n${textFooter}` : textFooter;
  const html = letterHtml(storedLetter, htmlFooter, variantBrand);
  if (!html.includes(OUTREACH_SOLICITATION_LINE) || !text.includes(OUTREACH_SOLICITATION_LINE)) return null;
  if (!text.includes(link) || !html.includes(escapeHtml(link))) return null;
  const subject = cleanHeader(input.subject);
  const to = cleanHeader(input.to);
  if (!subject || subject.length > 200 || !to) return null;
  return { from: HUMAN_SEND_FROM, to, subject, html, text };
}

function encodeBody(text: string) {
  const encoded = Buffer.from(text, "utf8").toString("base64");
  const lines: string[] = [];
  for (let index = 0; index < encoded.length; index += 76) lines.push(encoded.slice(index, index + 76));
  return lines.join("\r\n");
}

function rfcDate(date: Date) {
  return date.toUTCString().replace(/GMT$/, "+0000");
}

function messageIdList(value: string | undefined) {
  if (!value) return "";
  const clean = value.replace(/[\r\n]+/g, " ").trim();
  if (!clean || !/^<[^<>\s]+>(?:\s+<[^<>\s]+>)*$/.test(clean)) return "";
  return clean;
}

export function buildOutreachRfc822(input: OutreachRfc822Input): { rawRfc822Base64Url: string; messageId: string } & RenderedOutreach | null {
  const rendered = renderOutreachParts(input);
  if (!rendered) return null;
  const messageId = outreachMessageId(input.cardId, input.touch);
  const headers = [
    `Date: ${rfcDate(input.date ?? new Date())}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    `From: ${HUMAN_SEND_FROM}`,
    `To: ${rendered.to}`,
    `Subject: ${encodeSubject(rendered.subject)}`,
    `List-Unsubscribe: <${input.unsubscribeUrl.trim()}>`,
    "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
  ];
  const inReplyTo = messageIdList(input.inReplyTo);
  const references = messageIdList(input.references);
  if (inReplyTo) headers.push(`In-Reply-To: ${inReplyTo}`);
  if (references) headers.push(`References: ${references}`);
  const threadId = (input.threadId ?? "").trim();
  if (/^[A-Za-z0-9_-]{1,128}$/.test(threadId)) headers.push(`X-Gmail-Thread-Id: ${threadId}`);
  const boundary = `b_${randomBytes(16).toString("hex")}`;
  const lines = [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    encodeBody(rendered.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    encodeBody(rendered.html),
    `--${boundary}--`,
    "",
  ];
  return {
    ...rendered,
    messageId,
    rawRfc822Base64Url: Buffer.from(lines.join("\r\n"), "utf8").toString("base64url"),
  };
}
