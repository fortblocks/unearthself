/**
 * Space names and one-line descriptions are from the architecture brief.
 * Capacities, floor areas, facilities and catering are not confirmed: pages print placeholders.
 */

export type PrimarySpace = {
  id: "studio" | "commons" | "well";
  name: string;
  description: string;
};

export const PRIMARY_SPACES: PrimarySpace[] = [
  {
    id: "studio",
    name: "The Studio",
    description: "Smaller yoga, meditation and movement space.",
  },
  {
    id: "commons",
    name: "The Commons",
    description: "Main gathering and activity space.",
  },
  {
    id: "well",
    name: "The Well",
    description: "Wellness area.",
  },
];

export type OptionalWorkshopSpace =
  | {
      id: "haven-suite";
      name: string;
      description: string;
      to: "/haven";
      linkLabel: string;
    }
  | {
      id: "river-valley-castle";
      name: string;
      description: string;
    };

export const OPTIONAL_WORKSHOP_SPACES: OptionalWorkshopSpace[] = [
  {
    id: "haven-suite",
    name: "A Haven suite",
    description:
      "One of The Haven's suites, provided it is not already booked by a guest. This can be reserved in advance.",
    to: "/haven" as const,
    linkLabel: "Explore The Haven",
  },
  {
    id: "river-valley-castle",
    name: "River Valley Castle",
    description:
      "River Valley Castle, particularly for workshops requiring kitchen facilities, such as a beef tallow workshop.",
  },
];

/** Fields on the private venue page. Values are placeholders until confirmed. */
export const VENUE_FIELDS: { label: string; placeholder: string }[] = [
  { label: "Floor area", placeholder: "floor area" },
  { label: "Capacity and configurations", placeholder: "capacity" },
  { label: "Facilities and equipment", placeholder: "facilities and equipment" },
  { label: "Tables and chairs", placeholder: "tables and chairs" },
  { label: "Thermal circuit access", placeholder: "thermal circuit access" },
  { label: "Massage tables and treatment facilities", placeholder: "treatment facilities" },
  { label: "Catering", placeholder: "catering" },
  { label: "Photograph", placeholder: "photograph" },
];

export const HOST_FIELDS: { label: string; placeholder: string }[] = [
  { label: "Facilities and equipment", placeholder: "facilities and equipment" },
  { label: "Capacity", placeholder: "capacity" },
];
