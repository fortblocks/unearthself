import * as Tabs from "@radix-ui/react-tabs";
import { useEffect, useMemo, useRef, useState } from "react";
import { deskFocusRing } from "@/lib/desk-styles";
import { plainTextPreview, previewHeader, previewLinksNote } from "@/lib/lead-send-panel";

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`;

/**
 * Display-only copy of the preview HTML (spec §7.6e, LD-02): every link made inert, forms, refresh, base and
 * scripts removed, and a CSP that blocks every load. The string sent by sendDeskOutreach is never touched.
 */
export function inertEmailHtml(html: string) {
  if (typeof DOMParser === "undefined") return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const anchor of doc.querySelectorAll("a")) {
    anchor.removeAttribute("href");
    anchor.removeAttribute("target");
    anchor.removeAttribute("ping");
    anchor.setAttribute("style", `${anchor.getAttribute("style") ?? ""};text-decoration:underline;cursor:default`);
  }
  for (const node of doc.querySelectorAll('form, base, script, meta[http-equiv="refresh" i]')) node.remove();
  return `<!doctype html><html><head>${CSP}${doc.head.innerHTML}</head><body style="margin:16px">${doc.body.innerHTML}</body></html>`;
}

const tabClass = `inline-flex h-11 items-center border-b-2 border-transparent px-3 text-sm font-semibold text-shale transition-colors duration-150 ease-brand hover:text-coal data-[state=active]:border-coal data-[state=active]:text-coal ${deskFocusRing}`;

/** The /admin letter preview: To/From/Subject, the links note, then Email | Plain text tabs. */
export function LetterPreview({ preview }: { preview: { to: string; from: string; subject: string; html: string; text: string } }) {
  const safeHtml = useMemo(() => inertEmailHtml(preview.html), [preview.html]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(320);
  useEffect(() => setHeight(320), [safeHtml]);
  return (
    <div className="grid gap-4 border border-line bg-paper p-4" data-preview="outreach">
      {previewHeader(preview)}
      {previewLinksNote()}
      <Tabs.Root defaultValue="email" className="grid gap-4">
        <Tabs.List aria-label="Preview format" className="flex gap-2 border-b border-line">
          <Tabs.Trigger value="email" className={tabClass}>
            Email
          </Tabs.Trigger>
          <Tabs.Trigger value="text" className={tabClass}>
            Plain text
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="email" className={deskFocusRing}>
          <iframe
            ref={frame}
            sandbox="allow-same-origin"
            srcDoc={safeHtml}
            title="Email preview"
            className="block w-full border border-line bg-white"
            style={{ height }}
            onLoad={() => {
              const doc = frame.current?.contentDocument;
              if (doc) setHeight(Math.min(640, Math.max(160, doc.documentElement.scrollHeight)));
            }}
          />
        </Tabs.Content>
        <Tabs.Content value="text" className={deskFocusRing}>
          {plainTextPreview(preview.text)}
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
