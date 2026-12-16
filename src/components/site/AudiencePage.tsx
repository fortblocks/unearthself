import { Link } from "@tanstack/react-router";

export type AudienceOutcome = {
  title: string;
  lead: string;
  paragraphs: string[];
  image: string;
  alt: string;
};

export type AudiencePanel = {
  image: string;
  alt: string;
  heading: string;
  paragraphs: string[];
  cta: string;
  to: "/builder" | "/haven";
};

export type AudiencePageProps = {
  word: string;
  eyebrow: string;
  lede: string;
  heroImage: string;
  heroAlt: string;
  introLabel: string;
  introHeading: string;
  intro: string[];
  outcomes: AudienceOutcome[];
  extend: AudiencePanel;
  haven: AudiencePanel;
};

const FACTS = [
  { k: "Group size", v: "6–24 people" },
  { k: "Length", v: "3 days / 2 nights" },
  { k: "Location", v: "Drumheller, Alberta — approx. 90 minutes from Calgary" },
  { k: "Accommodation", v: "The Haven + Canalta (nearby hotel partner)" },
  { k: "Recovery", v: "Basecamp" },
];

const RUNES = ["play", "adaptability", "connection", "experience"];

const buttonClass =
  "inline-flex rounded-[2px] bg-ember px-7 py-3.5 text-[0.78rem] font-semibold tracking-[0.16em] text-white uppercase transition hover:shadow-[0_0_32px_rgba(242,104,76,0.45)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone motion-reduce:transition-none";

export function AudiencePage({
  word,
  eyebrow,
  lede,
  heroImage,
  heroAlt,
  introLabel,
  introHeading,
  intro,
  outcomes,
  extend,
  haven,
}: AudiencePageProps) {
  const longWord = word.includes(" ");
  return (
    <main className="overflow-hidden bg-coal text-fossil">
      <section className="relative min-h-[100dvh] px-6 pt-32 pb-16">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-30"
          style={{
            maskImage: "linear-gradient(to bottom, transparent 0%, black 20%, black 70%, transparent 100%)",
            WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 20%, black 70%, transparent 100%)",
          }}
        >
          <img src="/topo.png" alt="" className="h-full w-full object-cover" />
        </div>
        <div className="relative z-10 mx-auto flex max-w-7xl flex-col gap-12">
          <div className="flex items-center gap-4">
            <span aria-hidden="true" className="h-1 w-12 rounded-full bg-ember" />
            <p className="text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">{eyebrow}</p>
          </div>
          <h1
            className={`font-display leading-[0.82] tracking-tight uppercase ${
              longWord ? "text-[clamp(3.2rem,10vw,8.5rem)]" : "text-[clamp(4.5rem,19vw,17rem)]"
            }`}
          >
            {word}
            <span className="text-ember">.</span>
          </h1>
          <div className="grid gap-10 md:grid-cols-[1.1fr_1fr] md:items-end">
            <p className="max-w-[34ch] text-xl leading-relaxed text-fossil/85 md:text-2xl">{lede}</p>
            <div className="relative aspect-[16/10] overflow-hidden rounded-[4px] border border-fossil/10">
              <img src={heroImage} alt={heroAlt} className="h-full w-full object-cover" />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-coal/60 to-transparent" />
            </div>
          </div>
          <div aria-hidden="true" className="flex gap-6">
            {RUNES.map((r) => (
              <img key={r} src={`/runes/${r}.svg`} alt="" className="size-8 opacity-50 brightness-0 invert" />
            ))}
          </div>
        </div>
      </section>

      <section aria-label="Practical summary" className="border-y border-ember/30 bg-coal px-6 py-8">
        <dl className="mx-auto grid max-w-7xl gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-5">
          {FACTS.map((f) => (
            <div key={f.k}>
              <dt className="text-[0.7rem] tracking-[0.18em] text-sandstone uppercase">{f.k}</dt>
              <dd className="font-display mt-1 text-xl leading-tight uppercase">{f.v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="px-6 py-20">
        <div className="mx-auto max-w-3xl">
          <p className="mb-3 text-[0.7rem] tracking-[0.22em] text-ember uppercase">{introLabel}</p>
          <h2 className="font-display mb-6 text-4xl uppercase">{introHeading}</h2>
          {intro.map((para) => (
            <p key={para} className="mb-4 text-lg text-fossil/80 last:mb-0">
              {para}
            </p>
          ))}
        </div>
      </section>

      <section aria-label="What you take away" className="px-6 py-24 md:py-32">
        <div className="mx-auto flex max-w-7xl flex-col gap-24 md:gap-32">
          {outcomes.map((outcome, i) => (
            <article key={outcome.title} className="grid items-center gap-10 md:grid-cols-2 md:gap-16">
              <div className={i % 2 === 1 ? "md:order-2" : undefined}>
                <p className="font-display mb-4 text-[clamp(4rem,10vw,8rem)] leading-none text-ember">
                  {String(i + 1).padStart(2, "0")}
                </p>
                <h2 className="font-display mb-5 text-[clamp(2rem,4vw,3.25rem)] leading-[0.95] uppercase">
                  {outcome.title}
                </h2>
                <p className="mb-4 max-w-[46ch] text-xl leading-relaxed text-fossil">{outcome.lead}</p>
                {outcome.paragraphs.map((para) => (
                  <p key={para} className="mb-4 max-w-[46ch] text-lg leading-relaxed text-fossil/80 last:mb-0">
                    {para}
                  </p>
                ))}
              </div>
              <div className={`aspect-[4/5] overflow-hidden rounded-[4px] ${i % 2 === 1 ? "md:order-1" : ""}`}>
                <img
                  src={outcome.image}
                  alt={outcome.alt}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                />
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="bg-ember px-6 py-24 text-coal">
        <div className="mx-auto flex max-w-6xl flex-col gap-8 md:flex-row md:items-end md:justify-between">
          <h2 className="font-display text-[clamp(2.2rem,6vw,4.75rem)] leading-[0.9] uppercase">
            The discovery is in the journey.
          </h2>
          <Link
            to="/book/retreat"
            className="inline-flex shrink-0 rounded-[2px] bg-coal px-8 py-4 text-[0.85rem] font-semibold tracking-[0.16em] text-fossil uppercase focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fossil"
          >
            Start a conversation
          </Link>
        </div>
      </section>

      <section className="px-6 py-20" aria-labelledby="make-more-heading">
        <div className="mx-auto max-w-[58rem]">
          <p id="make-more-heading" className="mb-8 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">
            Make more of your stay
          </p>
          <div className="grid gap-6 md:grid-cols-2">
            {[extend, haven].map((panel) => (
              <article key={panel.heading}>
                <div className="aspect-[4/3] overflow-hidden bg-shale">
                  <img
                    src={panel.image}
                    alt={panel.alt}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                </div>
                <h3 className="font-display mt-4 text-3xl uppercase">{panel.heading}</h3>
                {panel.paragraphs.map((para) => (
                  <p key={para} className="mt-2 text-fossil/65">
                    {para}
                  </p>
                ))}
                <Link to={panel.to} className={`mt-6 ${buttonClass}`}>
                  {panel.cta}
                </Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="px-6 pb-24">
        <div className="mx-auto max-w-[58rem]">
          <Link to="/bootcamp" className={buttonClass}>
            Explore bootcamp
          </Link>
        </div>
      </section>
    </main>
  );
}
