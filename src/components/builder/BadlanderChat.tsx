import { FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MessageCircle, Send, X, Minimize2 } from "lucide-react";
import { nanoid } from "nanoid";
import { useBuilderStore } from "@/lib/store";
import { detectCurrentSeason } from "@/lib/time";
import { generateBadlanderReply, type ChatMessage } from "@/data/badlander";
import {
  PANEL_LOCKS_PAGE_SCROLL,
  focusControl,
  isEscapeKey,
  readPageScroll,
  restorePageScroll,
} from "@/components/builder/badlanderPanel";

const STARTERS = [
  "What does the cold plunge feel like?",
  "Suggest pairings for my plan",
  "What should we pack?",
  "Why is this better than a hotel offsite?",
];

export function BadlanderChat() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Badlander here. I know these canyons, these plunges, and what your team will remember. Ask me anything — activities, gear, pairings, or how to make Day 2 legendary.",
    },
  ]);
  const messagesRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const days = useBuilderStore((s) => s.days);
  const groupSize = useBuilderStore((s) => s.groupSize);
  const season = useBuilderStore((s) => s.season);

  useLayoutEffect(() => {
    if (!open) return;
    const snapshot = readPageScroll(document, window);
    const opener = openerRef.current;
    const onKey = (event: KeyboardEvent) => {
      if (!isEscapeKey(event.key)) return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    focusControl(closeRef.current);
    return () => {
      document.removeEventListener("keydown", onKey);
      restorePageScroll(snapshot, document, window, PANEL_LOCKS_PAGE_SCROLL);
      focusControl(opener);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const scroller = messagesRef.current;
    if (!scroller) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: reduce ? "auto" : "smooth" });
  }, [messages, open]);

  async function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;

    const userMsg: ChatMessage = { id: nanoid(8), role: "user", content: trimmed };
    setMessages((m) => [...m, userMsg]);
    setInput("");
    setBusy(true);

    await new Promise((r) => setTimeout(r, 280));
    const effective = season === "auto" ? detectCurrentSeason() : season;
    const reply = generateBadlanderReply({
      message: trimmed,
      days,
      groupSize,
      season: effective,
    });
    setMessages((m) => [...m, { id: nanoid(8), role: "assistant", content: reply }]);
    setBusy(false);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(input);
  }

  return (
    <>
      <button
        type="button"
        ref={openerRef}
        className="badlander-fab"
        hidden={open}
        onClick={() => setOpen(true)}
        aria-label="Open Badlander AI guide"
      >
        <MessageCircle size={22} />
        <span>Ask the Badlander</span>
      </button>

      {open && (
        <div
          className="badlander-panel"
          role="dialog"
          aria-modal="false"
          aria-labelledby="badlander-panel-title"
        >
          <header className="badlander-head">
            <div>
              <p className="badlander-label">AI Retreat Guide</p>
              <h2 id="badlander-panel-title">The Badlander</h2>
            </div>
            <div className="badlander-head-actions">
              <button type="button" onClick={() => setOpen(false)} aria-label="Minimize">
                <Minimize2 size={16} />
              </button>
              <button type="button" ref={closeRef} onClick={() => setOpen(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
          </header>

          <div className="badlander-messages" ref={messagesRef}>
            {messages.map((m) => (
              <div key={m.id} className={`chat-bubble ${m.role === "user" ? "is-user" : "is-ai"}`}>
                {m.content.split("\n").map((line, i) => (
                  <p key={i}>{formatLine(line)}</p>
                ))}
              </div>
            ))}
            {busy && <div className="chat-typing">Scouting the answer…</div>}
          </div>

          <div className="badlander-starters">
            {STARTERS.map((s) => (
              <button key={s} type="button" onClick={() => void send(s)}>
                {s}
              </button>
            ))}
          </div>

          <form className="badlander-form" onSubmit={onSubmit}>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about activities, gear, pairings…"
              aria-label="Message the Badlander"
            />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Send">
              <Send size={16} />
            </button>
          </form>
        </div>
      )}
    </>
  );
}

function formatLine(line: string) {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    return <span key={i}>{part}</span>;
  });
}
