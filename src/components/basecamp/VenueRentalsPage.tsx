import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import { offeringById } from "@/data/basecampOfferings";
import {
  VENUE_BRIDGE,
  VENUE_CANALTA,
  VENUE_ENQUIRY,
  VENUE_FORMATS,
  VENUE_HOST_POINTER,
  VENUE_SEPARATE,
  VENUE_SPACES_NOTE,
  VENUE_STAY,
  VENUE_TREATMENTS_NOTE,
} from "@/data/basecampPages";
import { PRIMARY_SPACES } from "@/data/basecampSpaces";
import { FieldList } from "@/components/basecamp/Placeholder";
import { Divider } from "@/components/site/Divider";
import { emberLink, textLink } from "@/components/basecamp/linkStyles";

const summary = offeringById("venue")?.summary ?? "";

export function VenueRentalsPage() {
  return (
    <article className="pt-32 pb-20">
      <div className="mx-auto max-w-3xl px-6">
        <p className="mb-4 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">Basecamp</p>
        <h1 className="font-display text-[clamp(2.4rem,6vw,4.6rem)] leading-[0.9] uppercase">Private venue rentals</h1>
        <p className="mt-6 text-lg text-fossil/80">{summary}</p>
        <p className="mt-4 text-lg text-fossil/80">{VENUE_BRIDGE}</p>
        <p className="mt-4">
          <Link to="/basecamp/host-a-workshop" className={textLink}>
            {VENUE_HOST_POINTER}
          </Link>
        </p>
      </div>

      <div className="mx-auto mt-12 max-w-3xl px-6">
        <section aria-labelledby="venue-formats">
          <h2 id="venue-formats" className="font-display text-3xl uppercase">
            Suitable gatherings
          </h2>
          <p className="mt-4 text-lg text-fossil/80">{VENUE_FORMATS}</p>
        </section>

        <section className="mt-12" aria-labelledby="venue-spaces">
          <h2 id="venue-spaces" className="font-display text-3xl uppercase">
            Spaces
          </h2>
          <p className="mt-4 text-lg text-fossil/80">{VENUE_SPACES_NOTE}</p>
        </section>
      </div>

        {PRIMARY_SPACES.map((space) => (
          <Fragment key={space.id}>
          <Divider />
          <section className="mx-auto max-w-3xl px-6 py-12" aria-labelledby={`venue-${space.id}`}>
            <h2 id={`venue-${space.id}`} className="font-display text-4xl uppercase">
              {space.name}
            </h2>
            <p className="mt-4 text-lg text-fossil/80">{space.description}</p>
            <FieldList
              rows={[
                { label: "Description", value: space.description },
                {
                  label: "In-house treatments",
                  value: (
                    <>
                      <Link to="/basecamp/treatments" className={textLink}>
                        Treatments & Thermal Circuit
                      </Link>
                      . {VENUE_TREATMENTS_NOTE}
                    </>
                  ),
                },
              ]}
            />
          </section>
          </Fragment>
        ))}

        <Divider />
        <section className="mx-auto max-w-3xl px-6 py-12" aria-labelledby="venue-stay">
          <h2 id="venue-stay" className="font-display text-4xl uppercase">
            Accommodation
          </h2>
          <p className="mt-4 text-lg text-fossil/80">{VENUE_STAY}</p>
          <p className="mt-4">
            <Link to="/haven" className={textLink}>
              Explore The Haven
            </Link>
          </p>
          <p className="mt-4 text-fossil/80">{VENUE_CANALTA}</p>
        </section>

        <Divider />
        <section className="mx-auto max-w-3xl px-6 py-12" aria-labelledby="venue-enquiry">
          <h2 id="venue-enquiry" className="font-display text-4xl uppercase">
            Enquire
          </h2>
          <p className="mt-4 text-lg text-fossil/80">{VENUE_ENQUIRY}</p>
          <p className="mt-4 text-fossil/70">{VENUE_SEPARATE}</p>
          <p className="mt-6">
            <Link to="/book/retreat" hash="private-venue-rental" className={emberLink}>
              Enquire about a private rental
            </Link>
          </p>
        </section>
    </article>
  );
}
