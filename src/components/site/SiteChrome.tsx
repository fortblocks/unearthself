import { Link, useRouterState } from "@tanstack/react-router";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { BookPanel } from "@/components/booking/BookPanel";
import { BookButton } from "@/components/site/BookButton";
import { RuneTape } from "@/components/site/RuneTape";
import { BASECAMP_OFFERINGS } from "@/data/basecampOfferings";

const links = [
  { to: "/bootcamp", label: "Bootcamp" },
  { to: "/basecamp", label: "Basecamp" },
  { to: "/haven", label: "Haven" },
  { to: "/journal", label: "Journal" },
];

function Mark() {
  return (
    <Link to="/" className="flex items-center gap-2.5 text-fossil">
      <img
        src="/logo.svg"
        alt=""
        width={22}
        height={22}
        className="size-6 shrink-0 brightness-0 invert opacity-90"
      />
      <span className="font-display text-[1.05rem] font-black uppercase leading-none tracking-[0.16em]">
        Unearth<span className="text-ember">self</span>
      </span>
    </Link>
  );
}

function navClass(active: boolean) {
  return `text-[0.8rem] font-semibold uppercase tracking-wide focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sandstone ${
    active ? "text-ember" : "text-fossil hover:text-ember"
  }`;
}

const CLOSE_DELAY_MS = 200;
const PANEL_GUTTER = 16;

function pointerCanHover() {
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

function BasecampNav({ active, pathname }: { active: boolean; pathname: string }) {
  const [open, setOpen] = useState(false);
  const [pathWhenOpen, setPathWhenOpen] = useState(pathname);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLAnchorElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const suppressFocus = useRef(false);

  if (pathname !== pathWhenOpen) {
    setPathWhenOpen(pathname);
    setOpen(false);
  }

  const clearClose = () => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const show = () => {
    clearClose();
    setOpen(true);
  };

  const showFromPointer = () => {
    if (!pointerCanHover()) return;
    show();
  };

  const scheduleClose = () => {
    if (!pointerCanHover()) return;
    clearClose();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      const current = document.activeElement;
      if (current instanceof Node && rootRef.current?.contains(current)) return;
      setOpen(false);
    }, CLOSE_DELAY_MS);
  };

  useEffect(() => clearClose, []);

  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const current = panelRef.current;
      const anchor = rootRef.current;
      if (!current || !anchor) return;
      const headerBottom =
        anchor.closest("header")?.getBoundingClientRect().bottom ?? anchor.getBoundingClientRect().bottom;
      const gap = Math.max(0, headerBottom - anchor.getBoundingClientRect().bottom);
      const pad = `${Math.ceil(gap)}px`;
      if (current.style.paddingTop !== pad) current.style.paddingTop = pad;
      current.style.left = "0px";
      const word = anchor.querySelector("a");
      const label = current.querySelector("a");
      let next = 0;
      if (word && label) next = word.getBoundingClientRect().left - label.getBoundingClientRect().left;
      current.style.left = `${next}px`;
      const rect = current.getBoundingClientRect();
      const overflowRight = rect.right - (window.innerWidth - PANEL_GUTTER);
      if (overflowRight > 0) next -= overflowRight;
      const overflowLeft = PANEL_GUTTER - (rect.left - Math.max(overflowRight, 0));
      if (overflowLeft > 0) next += overflowLeft;
      current.style.left = `${next}px`;
    };
    fit();
    const panel = panelRef.current;
    const observer = panel ? new ResizeObserver(fit) : null;
    if (panel) observer?.observe(panel);
    window.addEventListener("resize", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [open]);

  const onTriggerFocus = () => {
    if (suppressFocus.current) {
      suppressFocus.current = false;
      return;
    }
    show();
  };

  const onBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && rootRef.current?.contains(next)) return;
    clearClose();
    setOpen(false);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    clearClose();
    const trigger = triggerRef.current;
    if (trigger && document.activeElement !== trigger) {
      suppressFocus.current = true;
      trigger.focus();
    }
    setOpen(false);
  };

  return (
    <div
      ref={rootRef}
      className="relative flex items-center self-stretch"
      onMouseEnter={showFromPointer}
      onMouseLeave={scheduleClose}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      <Link
        ref={triggerRef}
        id="basecamp-nav"
        to="/basecamp"
        className={navClass(active)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls="basecamp-offerings"
        onFocus={onTriggerFocus}
      >
        Basecamp
      </Link>
      {open ? (
        <div ref={panelRef} className="absolute top-full left-0 z-[70] pt-[1.1rem]">
          <ul
            id="basecamp-offerings"
            aria-labelledby="basecamp-nav"
            className="basecamp-nav-menu min-w-72 border border-fossil/15 bg-coal py-1.5 pr-1.5 shadow-xl"
          >
            {BASECAMP_OFFERINGS.map((offering) => (
              <li key={offering.id}>
                <Link
                  to={offering.to}
                  className="block rounded-[2px] py-2.5 pr-3 text-[0.78rem] font-semibold tracking-wide text-fossil uppercase hover:bg-fossil/10 hover:text-ember focus-visible:bg-fossil/10 focus-visible:text-ember focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone"
                  aria-current={pathname === offering.to ? "page" : undefined}
                >
                  {offering.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function SiteChrome({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const onHaven = pathname.startsWith("/haven");
  const onBasecamp = pathname.startsWith("/basecamp");
  const onJournal = pathname.startsWith("/journal");
  const onD14 = pathname.startsWith("/d14");
  const onDesk = pathname.startsWith("/admin") || pathname.startsWith("/login");
  const onFound = pathname === "/found";
  const onQuest = pathname.startsWith("/quest");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const showSiteHeader = !(onD14 || onDesk || onFound || onQuest);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    const el = headerRef.current;
    if (!showSiteHeader || !el) return;
    const root = document.documentElement;
    const apply = () => {
      root.style.setProperty("--site-header-height", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--site-header-height");
    };
  }, [showSiteHeader]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    menuRef.current?.querySelector<HTMLElement>("a")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  if (!showSiteHeader) {
    return <>{children}</>;
  }

  return (
    <div className="min-h-screen bg-fossil text-coal">
      <header ref={headerRef} className="fixed top-0 right-0 left-0 z-50 bg-coal px-4 py-[1.1rem]">
        <div className="flex items-center justify-between">
          <Mark />
          <nav className="hidden items-center gap-7 md:flex" aria-label="Primary">
            {links.map((l) =>
              l.to === "/basecamp" ? (
                <BasecampNav key={l.to} active={onBasecamp} pathname={pathname} />
              ) : (
                <Link
                  key={l.to}
                  to={l.to}
                  className={navClass(
                    pathname === l.to || (l.to === "/haven" && onHaven) || (l.to === "/journal" && onJournal),
                  )}
                >
                  {l.label}
                </Link>
              ),
            )}
            <BookButton />
          </nav>
          <div className="flex items-center gap-3 md:hidden">
            <button
              type="button"
              ref={menuButtonRef}
              aria-expanded={menuOpen}
              aria-controls="site-menu"
              onClick={() => setMenuOpen((open) => !open)}
              className="rounded-[2px] border border-fossil/25 px-3 py-2 text-[0.8rem] font-semibold tracking-wide text-fossil uppercase focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone"
            >
              Menu
            </button>
            <BookButton />
          </div>
        </div>
        {menuOpen ? (
          <nav
            id="site-menu"
            ref={menuRef}
            aria-label="Pages"
            className="absolute top-full right-0 left-0 border-y border-fossil/20 bg-coal px-4 pt-4 pb-5 shadow-[0_18px_40px_rgba(0,0,0,0.55)] md:hidden"
          >
            <ul className="grid gap-1">
              <li>
                <Link to="/bootcamp" className={`block py-2 ${navClass(pathname === "/bootcamp")}`}>
                  Bootcamp
                </Link>
              </li>
              <li>
                <Link to="/basecamp" className={`block py-2 ${navClass(pathname === "/basecamp")}`}>
                  Basecamp
                </Link>
                <ul className="mt-1 ml-3 grid gap-1 border-l border-fossil/15 pl-3">
                  {BASECAMP_OFFERINGS.map((offering) => (
                    <li key={offering.id}>
                      <Link
                        to={offering.to}
                        className={`block py-2 text-[0.78rem] font-semibold tracking-wide uppercase focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone ${
                          pathname === offering.to ? "text-ember" : "text-fossil/85 hover:text-ember"
                        }`}
                        aria-current={pathname === offering.to ? "page" : undefined}
                      >
                        {offering.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </li>
              <li>
                <Link to="/haven" className={`block py-2 ${navClass(onHaven)}`}>
                  Haven
                </Link>
              </li>
              <li>
                <Link to="/journal" className={`block py-2 ${navClass(onJournal)}`}>
                  Journal
                </Link>
              </li>
            </ul>
          </nav>
        ) : null}
      </header>

      <main className="pt-0">{children}</main>
      <BookPanel />

      <footer className="bg-coal pt-16 text-[0.9rem] text-fossil/70">
        <div className="mx-auto grid max-w-7xl gap-6 px-4 pb-10 md:flex md:flex-nowrap md:gap-10">
          <div className="md:flex-[2_1_0]">
            <div className="mb-3">
              <Mark />
            </div>
            <p className="max-w-sm uppercase">
              PACE is the path.
              <br />
              Unearth Self is the purpose.
            </p>
          </div>
          <div className="md:flex-[1_1_0] md:min-w-0 md:whitespace-nowrap">
            <h4 className="mb-4 text-[0.8rem] font-semibold tracking-widest text-fossil uppercase">Explore</h4>
            <ul className="space-y-2">
              <li><Link to="/events" className="hover:text-fossil">Events</Link></li>
              <li><Link to="/drumheller" className="hover:text-fossil">Drumheller</Link></li>
              <li><Link to="/things-to-see" className="hover:text-fossil">Things to See</Link></li>
              <li><Link to="/journal" className="hover:text-fossil">Journal</Link></li>
            </ul>
          </div>
          <div className="md:flex-[1_1_0] md:min-w-0 md:whitespace-nowrap">
            <h4 className="mb-4 text-[0.8rem] font-semibold tracking-widest text-fossil uppercase">Experiences</h4>
            <ul className="space-y-2">
              <li><Link to="/bootcamp" className="hover:text-fossil">Badlands Bootcamp</Link></li>
              <li><Link to="/basecamp" className="hover:text-fossil">Basecamp</Link></li>
              <li><Link to="/haven" className="hover:text-fossil">The Haven</Link></li>
              <li><Link to="/packages" className="hover:text-fossil">Packages</Link></li>
              <li><Link to="/venue-rentals" className="hover:text-fossil">Venue Rentals</Link></li>
            </ul>
          </div>
          <div className="md:flex-[1_1_0] md:min-w-0 md:whitespace-nowrap">
            <h4 className="mb-4 text-[0.8rem] font-semibold tracking-widest text-fossil uppercase">Connect</h4>
            <ul className="space-y-2">
              <li><Link to="/about" className="hover:text-fossil">About</Link></li>
              <li><Link to="/book/retreat" className="hover:text-fossil">Inquiries</Link></li>
              <li><Link to="/find-us" className="hover:text-fossil">Find Us</Link></li>
              <li className="whitespace-normal leading-snug">
                356 4 St. W,<br />
                Drumheller, AB, T0J 0Y3
              </li>
              <li className="whitespace-normal">
                <a href="tel:+14038234567" className="hover:text-fossil focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone">
                  +1 (403) 823-4567
                </a>
              </li>
              <li>
                <a href="mailto:hello@unearthself.xyz" className="hover:text-fossil">
                  hello@unearthself.xyz
                </a>
              </li>
            </ul>
          </div>
        </div>
        <RuneTape />
      </footer>
    </div>
  );
}
