"use client";

import { useState } from "react";
import {
  TREATMENTS_BODY_LINE,
  TREATMENTS_CIRCUIT_LINE,
  TREATMENTS_LIGHT_LINE,
  TREATMENTS_SESSIONS_LINE,
  TEMP_IMAGE_CAPTION,
} from "@/data/basecampPages";
import { temporaryImage } from "@/data/basecampImages";
import { cad, PUBLIC_SECTIONS, publicTreatmentById, type Treatment } from "@/data/treatments";
import { useBooking } from "@/lib/booking/context";

const SECTION_LINE = {
  sessions: TREATMENTS_SESSIONS_LINE,
  circuit: TREATMENTS_CIRCUIT_LINE,
  light: TREATMENTS_LIGHT_LINE,
  body: TREATMENTS_BODY_LINE,
} as const;

const PARAGRAPH_BREAK = /\n\s*\n/;

export function TreatmentMenu() {
  const { addTreatment, lines } = useBooking();
  const [openId, setOpenId] = useState<string | null>(null);
  const thermal = temporaryImage("thermal-circuit");
  const treatmentSpace = temporaryImage("treatment-space");

  return (
    <div className="grid gap-16">
      {PUBLIC_SECTIONS.map((section) => {
        const treatments = section.ids
          .map((id) => publicTreatmentById(id))
          .filter((treatment): treatment is Treatment => Boolean(treatment));
        return (
          <section key={section.id}>
            {section.id === "sessions" ? (
              <figure className="mb-8">
                {/* TEMP IMAGE: stand-in from lounge.jpg. Adapted thermal-circuit file was missing. Replace with a real photo. */}
                <img src={thermal.src} alt={thermal.alt} className="aspect-[16/9] w-full object-cover" />
                <figcaption className="mt-2 text-sm text-fossil/50">{TEMP_IMAGE_CAPTION}</figcaption>
              </figure>
            ) : null}
            {section.id === "body" ? (
              <figure className="mb-8">
                {/* TEMP IMAGE: stand-in from reception.jpg. Adapted treatment-space file was missing. Replace with a real photo. */}
                <img src={treatmentSpace.src} alt={treatmentSpace.alt} className="aspect-[16/9] w-full object-cover" />
                <figcaption className="mt-2 text-sm text-fossil/50">{TEMP_IMAGE_CAPTION}</figcaption>
              </figure>
            ) : null}
            <h2 className="font-display mb-2 text-3xl uppercase">{section.title}</h2>
            <p className="mb-8 max-w-[52ch] text-fossil/70">{SECTION_LINE[section.id]}</p>
            <ul className="grid gap-x-16 gap-y-1 md:grid-cols-2">
              {treatments.map((treatment) => (
                <TreatmentRow
                  key={treatment.id}
                  treatment={treatment}
                  open={openId === treatment.id}
                  added={lines.some((line) => line.treatmentId === treatment.id)}
                  onToggle={() => setOpenId((current) => (current === treatment.id ? null : treatment.id))}
                  onBook={() => addTreatment(treatment)}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function TreatmentRow({
  treatment,
  open,
  added,
  onToggle,
  onBook,
}: {
  treatment: Treatment;
  open: boolean;
  added: boolean;
  onToggle: () => void;
  onBook: () => void;
}) {
  const description = treatment.description?.trim() ?? "";
  const paragraphs = description ? description.split(PARAGRAPH_BREAK) : [];
  const panelId = `treatment-${treatment.id}`;
  const buttonId = `${panelId}-button`;

  return (
    <li className="border-b border-fossil/10">
      <div className="flex items-center gap-3">
        <button
          type="button"
          id={buttonId}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className="group flex min-w-0 flex-1 items-center gap-3 py-4 text-left outline-none hover:text-sandstone focus-visible:text-sandstone focus-visible:underline"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{treatment.name}</span>
            <span className="mt-1 block text-sm text-fossil/45">{treatment.line}</span>
          </span>
          <span className="w-14 shrink-0 text-right text-sm tabular-nums text-sandstone">{cad(treatment.price)}</span>
        </button>
        <button
          type="button"
          onClick={onBook}
          aria-label={added ? `${treatment.name} is in the booking` : `Add ${treatment.name}`}
          aria-pressed={added}
          className={
            "flex h-8 w-8 shrink-0 items-center justify-center text-lg leading-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sandstone " +
            (added
              ? "bg-ember text-white"
              : "border border-fossil/20 text-fossil/80 hover:border-ember hover:text-ember")
          }
        >
          +
        </button>
      </div>
      <div id={panelId} role="region" aria-labelledby={buttonId} hidden={!open} className="max-w-[46ch] pb-5 pr-11">
        {paragraphs.length > 0 ? (
          <div className="space-y-3 text-base leading-relaxed text-fossil/80">
            {paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        ) : (
          <p className="text-base leading-relaxed text-fossil/75">
            {treatment.mins}
            <span className="mx-2 text-fossil/30" aria-hidden="true">
              ·
            </span>
            {treatment.line}
          </p>
        )}
      </div>
    </li>
  );
}
