import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import { offeringById } from "@/data/basecampOfferings";
import { HOST_BRIDGE, HOST_ENQUIRY, HOST_OTHER, HOST_SEPARATE } from "@/data/basecampPages";
import { OPTIONAL_WORKSHOP_SPACES, PRIMARY_SPACES } from "@/data/basecampSpaces";
import { FieldList } from "@/components/basecamp/Placeholder";
import { Divider } from "@/components/site/Divider";
import { emberLink, textLink } from "@/components/basecamp/linkStyles";

const summary = offeringById("host")?.summary ?? "";

export function HostWorkshopPage() {
  return (
    <article className="pt-32 pb-20">
      <div className="mx-auto max-w-3xl px-6">
        <p className="mb-4 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">Coming soon</p>
        <h1 className="font-display text-[clamp(2.4rem,6vw,4.6rem)] leading-[0.9] uppercase">Host a workshop</h1>
        <p className="mt-6 text-lg text-fossil/80">{summary}</p>
        <p className="mt-4 text-lg text-fossil/80">{HOST_BRIDGE}</p>
      </div>

      <div className="mt-8">
        {PRIMARY_SPACES.map((space) => (
          <Fragment key={space.id}>
          <Divider />
          <section className="mx-auto max-w-3xl px-6 py-12" aria-labelledby={`space-${space.id}`}>
            <h2 id={`space-${space.id}`} className="font-display text-4xl uppercase">
              {space.name}
            </h2>
            <p className="mt-4 text-lg text-fossil/80">{space.description}</p>
            <FieldList
              rows={[
                { label: "Suitable activities", value: space.description },
                {
                  label: "Booking enquiry",
                  value: (
                    <Link to="/book/retreat" hash="host-a-workshop" className={textLink}>
                      Enquire about hosting
                    </Link>
                  ),
                },
              ]}
            />
          </section>
          </Fragment>
        ))}

        <Divider />
        <section className="mx-auto max-w-3xl px-6 py-12" aria-labelledby="other-spaces">
          <h2 id="other-spaces" className="font-display text-4xl uppercase">
            Other spaces
          </h2>
          <p className="mt-4 text-lg text-fossil/80">{HOST_OTHER}</p>
          <div className="mt-8 grid gap-10">
            {OPTIONAL_WORKSHOP_SPACES.map((space) => (
              <article key={space.id}>
                <h3 className="font-display text-2xl uppercase">{space.name}</h3>
                <p className="mt-3 text-fossil/80">{space.description}</p>
                {"to" in space ? (
                  <p className="mt-3">
                    <Link to={space.to} className={textLink}>
                      {space.linkLabel}
                    </Link>
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        </section>

        <Divider />
        <section className="mx-auto max-w-3xl px-6 py-12" aria-labelledby="host-enquiry">
          <h2 id="host-enquiry" className="font-display text-4xl uppercase">
            Enquire
          </h2>
          <p className="mt-4 text-lg text-fossil/80">{HOST_ENQUIRY}</p>
          <p className="mt-4 text-fossil/70">{HOST_SEPARATE}</p>
          <p className="mt-6">
            <Link to="/book/retreat" hash="host-a-workshop" className={emberLink}>
              Enquire about hosting
            </Link>
          </p>
        </section>
      </div>
    </article>
  );
}
