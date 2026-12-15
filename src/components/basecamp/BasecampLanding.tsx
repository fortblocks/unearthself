"use client";

import { Link } from "@tanstack/react-router";
import { useBooking } from "@/lib/booking/context";
import { Divider } from "@/components/site/Divider";
import {
  HERO_KICKER,
  HERO_SENTENCE,
  STORY_LABEL,
  VISIT_INQUIRIES,
  VISIT_INTRO,
  VISIT_LABEL,
  VISIT_LOCATION,
  VISIT_MAPS,
  WHAT_IT_IS,
  WHAT_IT_IS_PARAGRAPHS,
} from "@/data/basecampCopy";
import { temporaryImage } from "@/data/basecampImages";
import { BASECAMP_OFFERINGS, type OfferingImage } from "@/data/basecampOfferings";
import { TEMP_IMAGE_CAPTION } from "@/data/basecampPages";
import { emberLink, quietLink, textLink } from "@/components/basecamp/linkStyles";

export function BasecampLanding() {
  const { setOpen } = useBooking();
  const thermal = temporaryImage("thermal-circuit");

  return (
    <>
      <section className="relative flex min-h-[70vh] items-end overflow-hidden">
        {/* TEMP IMAGE: stand-in from lounge.jpg. Adapted thermal-circuit file was missing. Replace with a real photo. */}
        <img src={thermal.src} alt={thermal.alt} className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-coal via-coal/55 to-coal/20" />
        <div className="relative z-10 mx-auto w-full max-w-5xl px-6 pb-16 pt-28">
          <p className="mb-4 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">{HERO_KICKER}</p>
          <h1 className="font-display mb-5 text-[clamp(2.6rem,7vw,5.2rem)] leading-[0.9] uppercase">
            Badlands
            <br />
            Basecamp
          </h1>
          <p className="mb-8 max-w-[40ch] text-lg text-fossil/85">{HERO_SENTENCE}</p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex rounded-[2px] bg-ember px-8 py-3.5 font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone"
          >
            Book your visit
          </button>
          <p className="mt-6 text-sm text-fossil/70">{TEMP_IMAGE_CAPTION}</p>
        </div>
      </section>

      <nav aria-label="Basecamp offerings" className="px-6 py-6">
        <ul className="mx-auto flex max-w-5xl flex-col gap-2 sm:flex-row sm:flex-wrap">
          {BASECAMP_OFFERINGS.map((offering) => (
            <li key={offering.id} className="sm:min-w-[10.5rem] sm:flex-1">
              <Link to={offering.to} className={`${quietLink} h-full w-full`}>
                {offering.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Divider />

      <section className="px-6 py-20">
        <div className="mx-auto max-w-3xl">
          <p className="mb-3 text-[0.7rem] tracking-[0.22em] text-sandstone uppercase">{STORY_LABEL}</p>
          <h2 className="font-display mb-6 text-4xl uppercase">{WHAT_IT_IS}</h2>
          {WHAT_IT_IS_PARAGRAPHS.map((paragraph, index) => (
            <p
              key={paragraph}
              className={
                index === WHAT_IT_IS_PARAGRAPHS.length - 1
                  ? "text-lg text-fossil/80"
                  : "mb-4 text-lg text-fossil/80"
              }
            >
              {paragraph}
            </p>
          ))}
        </div>
      </section>

      <Divider />

      <section aria-label="What Basecamp offers" className="px-6 py-20">
        <div className="mx-auto grid max-w-5xl gap-16">
          {BASECAMP_OFFERINGS.map((offering) => (
            <article key={offering.id} className="grid items-center gap-6 md:grid-cols-[minmax(0,18rem)_1fr] md:gap-10">
              <figure>
                <div className="aspect-[4/3] overflow-hidden bg-shale">
                  <OfferingThumb image={offering.image} />
                </div>
                {offering.image.temporaryId || offering.image.src === "/images/basecamp/building.jpg" ? (
                  <figcaption className="mt-2 text-sm text-fossil/50">{TEMP_IMAGE_CAPTION}</figcaption>
                ) : null}
              </figure>
              <div>
                <h2 className="font-display text-3xl uppercase md:text-4xl">{offering.title}</h2>
                {offering.comingSoon ? (
                  <p className="mt-3 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">Coming soon</p>
                ) : null}
                <p className="mt-4 text-lg text-fossil/80">{offering.summary}</p>
                <div className="mt-6 flex flex-wrap gap-3">
                  <Link to={offering.to} className={emberLink}>
                    {offering.linkLabel}
                  </Link>
                  {offering.secondary ? (
                    <Link to={offering.secondary.to} className={quietLink}>
                      {offering.secondary.label}
                    </Link>
                  ) : null}
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <Divider />

      <section className="px-6 py-20">
        <div className="mx-auto max-w-5xl">
          <h2 className="font-display mb-4 text-4xl uppercase">{VISIT_LABEL}</h2>
          <p className="max-w-3xl text-lg text-fossil/80">{VISIT_INTRO}</p>
          <dl className="mt-10 grid gap-8 md:grid-cols-3">
            <div>
              <dt className="text-[0.72rem] tracking-[0.22em] text-sandstone uppercase">Location</dt>
              <dd className="mt-3 text-fossil/85">
                <a href={VISIT_MAPS} className={textLink}>
                  {VISIT_LOCATION}
                </a>
              </dd>
            </div>
            <div>
              <dt className="text-[0.72rem] tracking-[0.22em] text-sandstone uppercase">Accommodation</dt>
              <dd className="mt-3 text-fossil/85">
                Explore stays at{" "}
                <Link to="/haven" className={textLink}>
                  The Haven
                </Link>{" "}
                and our nearby accommodation partner, Canalta.
              </dd>
            </div>
            <div>
              <dt className="text-[0.72rem] tracking-[0.22em] text-sandstone uppercase">Inquiries</dt>
              <dd className="mt-3 text-fossil/85">
                <Link to="/book/retreat" className={textLink}>
                  {VISIT_INQUIRIES}
                </Link>
              </dd>
            </div>
          </dl>
        </div>
      </section>
    </>
  );
}

function OfferingThumb({ image }: { image: OfferingImage }) {
  if (image.temporaryId === "thermal-circuit") {
    return (
      <>
        {/* TEMP IMAGE: stand-in from lounge.jpg. Adapted thermal-circuit file was missing. Replace with a real photo. */}
        <img src={image.src} alt={image.alt} className="h-full w-full object-cover" />
      </>
    );
  }
  if (image.temporaryId === "treatment-space") {
    return (
      <>
        {/* TEMP IMAGE: stand-in from reception.jpg. Adapted treatment-space file was missing. Replace with a real photo. */}
        <img src={image.src} alt={image.alt} className="h-full w-full object-cover" />
      </>
    );
  }
  return <img src={image.src} alt={image.alt} className="h-full w-full object-cover" />;
}
