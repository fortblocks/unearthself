/**
 * Temporary Basecamp photographs.
 * The adapted files (thermal-circuit-from-lounge-TEMP, treatment-space-from-reception-TEMP)
 * were not in the image folder on 2026-12-15. These are the existing repo photos used as stand-ins.
 * Replace each src with a real photograph. Do not treat these as finished art.
 */
export type TemporaryImage = {
  id: "thermal-circuit" | "treatment-space";
  src: string;
  alt: string;
  /** Adapted filename that was expected and missing. */
  replaces: string;
  note: string;
};

export const TEMPORARY_IMAGES: TemporaryImage[] = [
  {
    id: "thermal-circuit",
    src: "/images/basecamp/building.jpg",
    alt: "The Basecamp building, standing in for a Thermal Circuit photograph (temporary image)",
    replaces: "thermal-circuit-from-lounge-TEMP",
    note: "Stand-in is the existing building photo. Replace with a real Thermal Circuit photograph.",
  },
  {
    id: "treatment-space",
    src: "/images/basecamp/building.jpg",
    alt: "The Basecamp building, standing in for a treatment-space photograph (temporary image)",
    replaces: "treatment-space-from-reception-TEMP",
    note: "Stand-in is the existing building photo. Replace with a real treatment-space photograph.",
  },
];

export function temporaryImage(id: TemporaryImage["id"]) {
  const image = TEMPORARY_IMAGES.find((item) => item.id === id);
  if (!image) throw new Error(`Missing temporary image ${id}`);
  return image;
}
