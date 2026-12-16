import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { HomeGallery } from "@/components/site/HomeGallery";
import { RuneCards } from "@/components/site/RuneCards";

export const Route = createFileRoute("/bootcamp")({
  component: BootcampPage,
  head: () => ({
    meta: [
      { title: "Badlands Bootcamp - Unearth Self" },
      {
        name: "description",
        content:
          "A 3 day 2 night expedition in the Canadian Badlands for groups of 6 to 24. Land, PACE, recovery at Basecamp. Drumheller.",
      },
    ],
  }),
});

const facts: { k: string; v: string; note?: string }[] = [
  { k: "Group", v: "6–24 people" },
  { k: "Length", v: "2 nights 3 days", note: "+ options to extend" },
  { k: "From Calgary", v: "90 minutes" },
  { k: "Sleep", v: "Haven + Canalta" },
];

const runes = [
  {
    name: "Play",
    slug: "play",
    line: "Start before you have the right answer. The land rewards those willing to take the next step without knowing how it will unfold.",
  },
  {
    name: "Adaptability",
    slug: "adaptability",
    line: "Adaptability is noticing when circumstances change, staying open to what the moment requires and choosing a response beyond the one you first planned.",
  },
  {
    name: "Connection",
    slug: "connection",
    line: "Some things can only be unearthed through connection — with the people we meet, the places we encounter and the parts of ourselves we rediscover.",
  },
  {
    name: "Experience",
    slug: "experience",
    line: "In a landscape shaped by millions of years, embodied presence brings you back to the remarkable fact of being here, now.",
  },
];

const audiences = [
  {
    title: "Teams",
    line: "For corporate teams, leadership groups and established crews looking to strengthen connection, build adaptability and discover new ways of working together.",
    to: "/for/teams",
  },
  {
    title: "Families",
    line: "For families seeking something beyond the ordinary getaway — a shared adventure filled with discovery, challenge and opportunities to connect across generations.",
    to: "/for/families",
  },
  {
    title: "Private groups",
    line: "For friends, clubs and special-interest groups looking to step outside the everyday, share an adventure and create lasting memories together.",
    to: "/for/private-groups",
  },
] as const;

const whatItIs = [
  "Badlands Bootcamp is a three-day, two-night expedition for groups of 6–24, with the option to extend your time in the Valley. Created for teams, families, clubs and groups of friends, the expedition takes participants out of familiar surroundings and into the extraordinary landscape of the Drumheller Badlands.",
  "The expedition unfolds through the four Runes of PACE: Play, Adaptability, Connection and Experience. Across the landscape, groups encounter a sequence of challenges, discoveries and shared experiences. Each Rune embodies a principle to explore, put into practice and carry forward throughout the expedition.",
  "A dedicated app companion guides the expedition and serves as a tool for self-reflection, revealing clues, coordinates and challenges as the group moves through the landscape.",
  "Days are spent exploring hoodoo country and the Red Deer Valley. Nights are spent at The Haven or nearby Canalta. Back at Basecamp, Thermal Therapy Circuits and restorative body treatments offer time to recover and integrate.",
  "This isn't a test of who is strongest, fastest or fittest. It's an opportunity to discover how people respond to the unexpected, how they relate to one another and what becomes possible when they approach the unknown together.",
  "Set in Drumheller, approximately 90 minutes from Calgary, the expedition unfolds in a landscape unlike anywhere else.",
];

type Day = {
  kicker: string;
  title: string;
  short: string;
  paragraphs: string[];
};

const days: Day[] = [
  {
    kicker: "Day one — Play",
    title: "Learning through play",
    short:
      "Step outside the familiar and into a world of improvisation, experimentation and playful discovery, where there's no need to get it right.",
    paragraphs: [
      "Improv games and theatre-sports-style exercises introduce the Rune of Play through participation and experimentation. Guided meditation and reflective prompts through the app create space to pause, notice and explore the experience, with opportunities for optional group sharing. The day establishes a shared foundation for the expedition ahead.",
    ],
  },
  {
    kicker: "Day two — Adapt and Connect",
    title: "From the canyon to the community.",
    short:
      "From the rugged canyon landscape to the heart of Drumheller, discover what happens when plans change, perspectives meet and unexpected connections emerge.",
    paragraphs: [
      "The expedition moves beyond Basecamp and into the landscape and community of Drumheller. In Horseshoe Canyon, participants navigate a series of challenges shaped by uncertainty, changing conditions and incomplete information. The experience invites them to notice their automatic responses, reconsider their approach and discover new ways forward.",
      "In the afternoon, the expedition moves into downtown Drumheller. Working in pairs, participants follow clues, connect with local businesses and community members, and gather fragments of a larger story. What begins as separate discoveries comes together to reveal something that could not have been uncovered alone.",
      "Back at Basecamp, Connection continues inward. A hydrotherapy circuit and restorative body treatment create space to reconnect with the body, relax and restore after a full day of exploration.",
    ],
  },
  {
    kicker: "Day three — Experience",
    title: "A different sense of time.",
    short:
      "The final expedition takes participants into the ancient Badlands, where deep time, extraordinary landscapes and moments of reflection invite a different perspective on life.",
    paragraphs: [
      "The final expedition begins in Rosedale, with a visit to Fossil World before participants walk the Eleven Bridges towards the Last Chance Saloon.",
      "Surrounded by a landscape shaped over millions of years, the journey offers a different perspective on the briefness and possibility of human life. Along the bridges, short prompts invite participants to reconnect with their senses, notice their surroundings and become more present in the moment.",
      "As the journey unfolds, the prompts bring Play, Adaptability and Connection back into focus, inviting participants to consider how these capacities can be carried into everyday life.",
      "At the Last Chance Saloon, a true local story connects the ancient landscape to the ordinary human lives lived within it. The expedition's final message brings the four Runes together: ways of meeting life that are not simply understood, but experienced.",
    ],
  },
];

const trailQuest = [
  "TrailQuest is your digital expedition companion, downloaded onto your personal phone and guiding you through an unfolding story of clues, challenges and discoveries across the Badlands and Drumheller.",
  "Follow the trail, uncover fragments of the expedition's story, complete challenges and collect the discoveries that bring each Rune to life. Along the way, prompts invite you to pause, reflect and notice something new about the experience and yourself.",
  "The Runes aren't revealed before you begin. They're unearthed through the experiences themselves, giving meaning to what you've encountered and building towards the bigger picture.",
  "Badlands Bootcamp happens offscreen. The meaning and connections are created through your own experiences, discoveries and interactions. TrailQuest is there to guide your journey and keep a record of what you unearth along the way.",
];

function DayCards() {
  const [open, setOpen] = useState<Day | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      if (e.key === "Tab") {
        e.preventDefault();
        closeRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      triggerRef.current?.focus();
    };
  }, [open]);

  return (
    <>
      <div className="grid gap-6 md:grid-cols-3">
        {days.map((day, index) => {
          const expanded = open?.kicker === day.kicker;
          const titleId = `day-${index}-title`;
          const shortId = `day-${index}-short`;
          return (
            <article
              key={day.kicker}
              className="group relative flex flex-col rounded-[4px] border border-fossil/10 bg-fossil/[0.03] p-6 pt-8 transition duration-300 hover:border-ember/60 hover:shadow-[0_0_32px_rgba(242,104,76,0.35)] motion-reduce:transition-none"
            >
              <span aria-hidden="true" className="absolute top-0 left-6 h-1 w-10 -translate-y-1/2 rounded-full bg-ember" />
              <p className="mb-2 text-[0.7rem] tracking-[0.18em] text-ember uppercase">{day.kicker}</p>
              <h3 id={titleId} className="font-display mb-2 text-2xl uppercase">
                {day.title}
              </h3>
              <p id={shortId} className="flex-1 text-fossil/70">
                {day.short}
              </p>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={expanded}
                aria-labelledby={titleId}
                aria-describedby={shortId}
                onClick={(e) => {
                  triggerRef.current = e.currentTarget;
                  setOpen(day);
                }}
                className="absolute inset-0 rounded-[4px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ember"
              />
            </article>
          );
        })}
      </div>

      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-coal/85 p-3 md:p-6"
          onClick={() => setOpen(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="day-dialog-title"
            className="relative max-h-[94vh] w-full overflow-y-auto rounded-[4px] border border-ember/40 bg-coal p-8 text-fossil shadow-[0_0_48px_rgba(242,104,76,0.25)] md:max-h-[88vh] md:w-[min(92vw,64rem)] md:p-16"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              ref={closeRef}
              type="button"
              aria-label="Close"
              onClick={() => setOpen(null)}
              className="absolute top-4 right-4 flex size-9 items-center justify-center text-fossil/70 transition-colors hover:text-ember focus-visible:outline-2 focus-visible:outline-ember motion-reduce:transition-none"
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
            <p className="mb-3 text-[0.7rem] tracking-[0.18em] text-ember uppercase">{open.kicker}</p>
            <h3 id="day-dialog-title" className="font-display mb-8 text-4xl uppercase md:text-6xl">
              {open.title}
            </h3>
            <div className="max-w-prose space-y-5 text-lg leading-relaxed text-fossil/85 md:text-xl">
              {open.paragraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function BootcampPage() {
  return (
    <main className="bg-coal text-fossil">
      <section className="relative flex min-h-[70vh] items-end overflow-hidden">
        <div
          className="absolute inset-0 bg-cover"
          style={{
            backgroundImage:
              "linear-gradient(to top, rgba(22,23,24,0.78) 0%, rgba(22,23,24,0.12) 50%), url('/images/bootcamp-crew.jpg')",
            backgroundPosition: "58% 72%",
          }}
          role="img"
          aria-label="Four people with backpacks walking a canyon track in the Badlands"
        />
        <div className="relative z-10 mx-auto w-full max-w-5xl px-6 pb-16 pt-28">
          <p className="mb-4 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">The expedition</p>
          <h1 className="font-display mb-5 min-h-[1.8em] text-[clamp(2.6rem,7vw,5.2rem)] leading-[0.9] uppercase">
            Badlands
            <br />
            Bootcamp
          </h1>
          <p className="mb-8 max-w-[46ch] text-lg text-fossil/85">
            A group goes out onto the land, navigates challenges, discovers new perspectives and returns with a deeper
            connection to themselves, each other and the natural world.
          </p>
          <Link
            to="/book/retreat"
            className="inline-flex rounded-[2px] bg-ember px-8 py-3.5 font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone"
          >
            Request a conversation
          </Link>
        </div>
      </section>

      <section className="px-6 py-20">
        <div className="mx-auto max-w-3xl">
          <p className="mb-3 text-[0.7rem] tracking-[0.22em] text-sandstone uppercase">What it is</p>
          <h2 className="font-display mb-6 text-4xl uppercase">A few days on the land.</h2>
          {whatItIs.map((paragraph) => (
            <p key={paragraph} className="mb-4 text-lg text-fossil/80 last:mb-0">
              {paragraph}
            </p>
          ))}
        </div>
      </section>

      <HomeGallery />

      <section className="px-6 py-16" aria-label="At a glance">
        <div className="mx-auto grid max-w-5xl grid-cols-2 gap-y-12 md:grid-cols-4 md:gap-y-0 md:divide-x md:divide-fossil/10">
          {facts.map((f) => (
            <div key={f.k} className="px-4 text-center">
              <p className="mb-2 text-[0.7rem] tracking-[0.18em] text-sandstone uppercase">{f.k}</p>
              <p className="font-display text-2xl uppercase">{f.v}</p>
              {f.note ? <p className="mt-2 text-sm text-fossil/60">{f.note}</p> : null}
            </div>
          ))}
        </div>
      </section>

      <div aria-hidden="true" className="px-6">
        <div className="mx-auto max-w-5xl">
          <div className="mx-auto h-px w-1/2 bg-fossil/15" />
        </div>
      </div>

      <section className="px-6 py-20">
        <div className="mx-auto max-w-6xl">
          <p className="mb-10 text-[0.7rem] tracking-[0.22em] text-sandstone uppercase">Who it's for</p>
          <div className="grid gap-6 md:grid-cols-3">
            {audiences.map((a) => (
              <Link
                key={a.title}
                to={a.to}
                className="group relative flex flex-col rounded-[4px] border border-fossil/10 bg-fossil/[0.03] p-6 pt-8 transition duration-300 hover:border-ember/60 hover:shadow-[0_0_32px_rgba(242,104,76,0.35)] focus-visible:border-ember/60 focus-visible:shadow-[0_0_32px_rgba(242,104,76,0.35)] focus-visible:outline-none motion-reduce:transition-none"
              >
                <span aria-hidden="true" className="absolute top-0 left-6 h-1 w-10 -translate-y-1/2 rounded-full bg-ember" />
                <h3 className="font-display mb-2 text-2xl uppercase">{a.title}</h3>
                <p className="flex-1 text-fossil/70">{a.line}</p>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <div aria-hidden="true" className="px-6">
        <div className="mx-auto max-w-5xl">
          <div className="mx-auto h-px w-1/2 bg-fossil/15" />
        </div>
      </div>
      <section className="px-6 py-20">
        <div className="mx-auto max-w-6xl">
          <p className="mb-3 text-[0.7rem] tracking-[0.22em] text-sandstone uppercase">A typical three days</p>
          <h2 className="font-display mb-10 text-4xl uppercase">The discovery is in the journey</h2>
          <DayCards />
        </div>
      </section>

      <div aria-hidden="true" className="px-6">
        <div className="mx-auto max-w-5xl">
          <div className="mx-auto h-px w-1/2 bg-fossil/15" />
        </div>
      </div>
      <section className="px-6 py-20">
        <div className="mx-auto max-w-6xl">
          <div className="mx-auto text-center">
            <p className="mb-3 text-[0.7rem] tracking-[0.22em] text-sandstone uppercase">PACE</p>
            <h2 className="font-display mb-4 text-4xl uppercase">Four Runes. One expedition.</h2>
            <p className="font-display mb-6 text-2xl uppercase">PACE is the path. Unearth Self is the purpose.</p>
          </div>
          <p className="mx-auto mb-4 max-w-[58ch] text-center text-lg text-fossil/80">
            A Rune is a mark for a way of moving through the Badlands, a capacity you practise on the land and then
            carry when you leave.
          </p>
          <p className="mx-auto mb-12 max-w-[58ch] text-center text-fossil/65">
            PACE is the sequence: Play, Adaptability, Connection, Experience. Each day of Bootcamp reveals one, puts
            you inside it, and asks you to choose again. The four marks below are how that sequence is held.
          </p>
          <RuneCards runes={runes} />
        </div>
      </section>

      <div aria-hidden="true" className="px-6">
        <div className="mx-auto max-w-5xl">
          <div className="mx-auto h-px w-1/2 bg-fossil/15" />
        </div>
      </div>
      <section className="px-6 py-20">
        <div className="mx-auto max-w-6xl">
          <p className="mb-3 text-[0.7rem] tracking-[0.22em] text-sandstone uppercase">Trail Quest</p>
          <h2 className="font-display mb-6 text-4xl uppercase">Trail Quest</h2>
          <div className="max-w-[58ch] space-y-4 border-l-2 border-ember pl-6">
            {trailQuest.map((paragraph) => (
              <p key={paragraph} className="text-lg text-fossil/80">
                {paragraph}
              </p>
            ))}
          </div>
        </div>
      </section>

      <div aria-hidden="true" className="px-6">
        <div className="mx-auto max-w-5xl">
          <div className="mx-auto h-px w-1/2 bg-fossil/15" />
        </div>
      </div>
      <section className="px-6 py-20">
        <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-2">
          <article>
            <Link
              to="/haven"
              className="group block focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sandstone"
            >
              <div className="aspect-[16/9] overflow-hidden bg-shale">
                <img
                  src="/images/haven/elowen/elowen-01.jpg"
                  alt="A lit candle on the edge of a bathtub in warm light"
                  className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                />
              </div>
              <p className="mt-5 text-[0.7rem] tracking-[0.18em] text-sandstone uppercase">Stay</p>
              <h3 className="font-display mt-1 text-3xl uppercase">The Haven</h3>
              <p className="mt-2 text-fossil/65">
                Choose from four on-site suites, your place to rest, recharge and settle in between expeditions.
              </p>
              <p className="mt-2 text-sm text-fossil/50">
                Additional accommodations available for bigger groups through our hotel partner, Canalta.
              </p>
              <span className="mt-4 inline-block text-[0.85rem] font-semibold text-ember">Explore Haven</span>
            </Link>
          </article>
          <article>
            <div className="aspect-[16/9] overflow-hidden bg-shale">
              <img
                src="/images/basecamp/lounge.jpg"
                alt="Unoccupied Basecamp lounge with a terracotta plaster wall, light wood floor, and warm seating"
                className="h-full w-full object-cover"
              />
            </div>
            <p className="mt-5 text-[0.7rem] tracking-[0.18em] text-sandstone uppercase">Restore</p>
            <h3 className="font-display mt-1 text-3xl uppercase">Basecamp</h3>
            <p className="mt-2 text-fossil/65">
              Your place to unwind, recharge and reconnect. Enjoy restorative wellness facilities, comfortable gathering
              spaces and room to settle into the slower rhythms of retreat life.
            </p>
          </article>
        </div>
      </section>

      <section className="bg-fossil px-6 py-16 text-coal">
        <div className="mx-auto max-w-3xl">
          <h2 className="font-display text-4xl uppercase">Plan your expedition.</h2>
          <p className="mt-4 text-lg text-coal/75">
            Badlands Bootcamp is designed for groups of 6–24, with a three-day, two-night expedition as the starting
            point.
          </p>
          <p className="mt-4 text-lg text-coal/75">
            Whether you're bringing a corporate team, family or group of friends, we'd love to hear what you have in
            mind. Tell us a little about your group and when you'd like to visit, and let's start planning your
            expedition.
          </p>
          <p className="mt-4 text-lg text-coal/75">
            Looking to make more of your time in the Valley? We can help shape an extended, custom retreat with
            additional days, special events and independent excursions before or after the Bootcamp.
          </p>
          <Link
            to="/book/retreat"
            className="mt-8 inline-flex rounded-[2px] bg-ember px-8 py-3.5 text-[0.78rem] font-semibold tracking-[0.16em] text-white uppercase focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coal"
          >
            Start a conversation
          </Link>
        </div>
      </section>
    </main>
  );
}
