import { Link, useRouterState } from "@tanstack/react-router";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
                <div key={l.to} className="flex items-center">
                  <Link to="/basecamp" className={navClass(onBasecamp)}>
                    Basecamp
                  </Link>
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger
                      aria-label="Show Basecamp offerings"
                      className="ml-1 inline-flex h-7 w-7 items-center justify-center text-fossil/80 hover:text-ember focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone data-[state=open]:text-ember"
                    >
                      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                        <path d="M2 3.5 L5 6.5 L8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                      </svg>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content
                        align="start"
                        sideOffset={12}
                        className="z-[70] min-w-72 border border-fossil/15 bg-coal p-1.5 shadow-xl"
                      >
                        {BASECAMP_OFFERINGS.map((offering) => (
                          <DropdownMenu.Item key={offering.id} asChild>
                            <Link
                              to={offering.to}
                              className="block rounded-[2px] px-3 py-2.5 text-[0.78rem] font-semibold tracking-wide text-fossil uppercase outline-none data-[highlighted]:bg-fossil/10 data-[highlighted]:text-ember"
                              aria-current={pathname === offering.to ? "page" : undefined}
                            >
                              {offering.title}
                            </Link>
                          </DropdownMenu.Item>
                        ))}
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>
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
