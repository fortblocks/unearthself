import { CLASS_OFFERINGS } from "@/data/basecampClasses";
import { offeringById } from "@/data/basecampOfferings";
import {
  CLASSES_BOOKING_NOTE,
  CLASSES_BRIDGE,
  CLASSES_DESCRIPTION_NOTE,
  CLASSES_KINDS,
  CLASSES_PRICE_NOTE,
  CLASSES_SCHEDULE_NOTE,
} from "@/data/basecampPages";
import { Placeholder } from "@/components/basecamp/Placeholder";

const summary = offeringById("classes")?.summary ?? "";

export function ClassesPage() {
  return (
    <article className="px-6 pt-32 pb-20">
      <div className="mx-auto max-w-5xl">
        <div className="max-w-3xl">
          <p className="mb-4 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">Coming soon</p>
          <h1 className="font-display text-[clamp(2.4rem,6vw,4.6rem)] leading-[0.9] uppercase">Classes & workshops</h1>
          <p className="mt-6 text-lg text-fossil/80">{summary}</p>
          <p className="mt-4 text-lg text-fossil/80">{CLASSES_BRIDGE}</p>
          <p className="mt-4 text-lg text-fossil/80">{CLASSES_KINDS}</p>
        </div>

        <div className="mt-16">
        <section aria-labelledby="class-schedule">
          <h2 id="class-schedule" className="font-display text-3xl uppercase">
            Class schedule
          </h2>
          <p className="mt-3 max-w-3xl text-fossil/70">{CLASSES_SCHEDULE_NOTE}</p>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[36rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-fossil/15 text-[0.72rem] tracking-[0.18em] text-sandstone uppercase">
                  <th scope="col" className="py-3 pr-4 font-medium">
                    Date
                  </th>
                  <th scope="col" className="py-3 pr-4 font-medium">
                    Class
                  </th>
                  <th scope="col" className="py-3 pr-4 font-medium">
                    Time
                  </th>
                  <th scope="col" className="py-3 font-medium">
                    Price
                  </th>
                </tr>
              </thead>
              <tbody>
                {CLASS_OFFERINGS.length === 0 ? (
                  <tr className="border-b border-fossil/10">
                    <td className="py-4 pr-4">
                      <Placeholder name="class date" />
                    </td>
                    <td className="py-4 pr-4">
                      <Placeholder name="class name" />
                    </td>
                    <td className="py-4 pr-4">
                      <Placeholder name="time" />
                    </td>
                    <td className="py-4">
                      <Placeholder name="price" />
                    </td>
                  </tr>
                ) : (
                  CLASS_OFFERINGS.map((item) => (
                    <tr key={item.id} className="border-b border-fossil/10">
                      <td className="py-4 pr-4">{item.date}</td>
                      <td className="py-4 pr-4">{item.name}</td>
                      <td className="py-4 pr-4">{item.time}</td>
                      <td className="py-4">{item.price}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-16" aria-labelledby="class-descriptions">
          <h2 id="class-descriptions" className="font-display text-3xl uppercase">
            Class descriptions
          </h2>
          <p className="mt-3 max-w-3xl text-fossil/70">{CLASSES_DESCRIPTION_NOTE}</p>
          {CLASS_OFFERINGS.length === 0 ? (
            <div className="mt-6 border border-fossil/10 p-5">
              <p className="text-[0.72rem] tracking-[0.18em] text-sandstone uppercase">
                <Placeholder name="class name" />
              </p>
              <p className="mt-3 text-fossil/80">
                <Placeholder name="class description" />
              </p>
            </div>
          ) : (
            <div className="mt-6 grid gap-4">
              {CLASS_OFFERINGS.map((item) => (
                <article key={item.id} className="border border-fossil/10 p-5">
                  <h3 className="font-display text-2xl uppercase">{item.name}</h3>
                  <p className="mt-3 text-fossil/80">{item.description}</p>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="mt-16" aria-labelledby="class-pricing">
          <h2 id="class-pricing" className="font-display text-3xl uppercase">
            Pricing
          </h2>
          <p className="mt-3 text-fossil/70">{CLASSES_PRICE_NOTE}</p>
          <p className="mt-4">
            <Placeholder name="price" />
          </p>
        </section>

        <section className="mt-16" aria-labelledby="class-booking">
          <h2 id="class-booking" className="font-display text-3xl uppercase">
            Booking
          </h2>
          <p className="mt-3 max-w-3xl text-fossil/70">{CLASSES_BOOKING_NOTE}</p>
          <p className="mt-4 border border-dashed border-fossil/20 px-5 py-6">
            <Placeholder name="booking" />
          </p>
        </section>
        </div>
      </div>
    </article>
  );
}
