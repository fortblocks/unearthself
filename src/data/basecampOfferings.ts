import { temporaryImage } from "./basecampImages.ts";

export type OfferingRoute =
  | "/basecamp/treatments"
  | "/basecamp/classes"
  | "/packages"
  | "/basecamp/host-a-workshop"
  | "/basecamp/venue-rentals";

export type OfferingImage = {
  src: string;
  alt: string;
  /** Set when the photo is a listed temporary stand-in. */
  temporaryId?: "thermal-circuit" | "treatment-space";
};

export type BasecampOffering = {
  id: string;
  title: string;
  to: OfferingRoute;
  /** Working-draft section copy, verbatim. */
  summary: string;
  linkLabel: string;
  comingSoon?: boolean;
  secondary?: { to: "/builder"; label: string };
  image: OfferingImage;
};

const thermal = temporaryImage("thermal-circuit");
const treatmentSpace = temporaryImage("treatment-space");

/** Five Basecamp offerings, in the locked order. Retreat Builder is a second link on packages, not a sixth button. */
export const BASECAMP_OFFERINGS: BasecampOffering[] = [
  {
    id: "treatments",
    title: "Treatments & Thermal Circuit",
    to: "/basecamp/treatments",
    summary:
      "Explore the restorative benefits of deep heat, cold immersion and rejuvenating light through our Thermal Therapy Circuit, including infrared sauna, Himalayan salt sauna and cold plunge. Complement your experience with therapeutic bodywork, massage and treatments.",
    linkLabel: "Explore wellness",
    image: { src: thermal.src, alt: thermal.alt, temporaryId: "thermal-circuit" },
  },
  {
    id: "classes",
    title: "Classes & Workshops",
    to: "/basecamp/classes",
    summary:
      "From movement and meditation to creative workshops and shared learning, discover opportunities to explore new interests, develop skills and connect with others. Our programme of classes and workshops is coming soon.",
    linkLabel: "Explore classes",
    image: {
      src: "/images/basecamp/building.jpg",
      alt: "The Basecamp building in Drumheller",
    },
  },
  {
    id: "packages",
    title: "Adventure-Wellness Packages",
    to: "/packages",
    summary:
      "Discover a different side of the Badlands through experiences that bring together outdoor adventure, wellness and time to reconnect. Choose from six curated packages or use our Retreat Builder to create your own getaway itinerary.",
    linkLabel: "Explore packages",
    secondary: { to: "/builder", label: "Build retreat" },
    image: {
      src: "/images/exp-hoodoos.jpg",
      alt: "Hoodoos in the Badlands",
    },
  },
  {
    id: "host",
    title: "Host a Workshop",
    to: "/basecamp/host-a-workshop",
    summary:
      "Bring your ideas, expertise and experiences to Basecamp. Whether you're an instructor, practitioner or facilitator, discover spaces to host your own classes, workshops and gatherings in a setting designed for connection and shared experiences.",
    linkLabel: "Explore hosting options",
    comingSoon: true,
    image: {
      src: "/images/basecamp/building.jpg",
      alt: "The Basecamp building in Drumheller",
    },
  },
  {
    id: "venue",
    title: "Private Venue Rentals",
    to: "/basecamp/venue-rentals",
    summary:
      "Set the scene for something memorable, from corporate gatherings and seminars to private events and retreats. Basecamp offers a distinctive setting with versatile spaces and wellness facilities to make your event your own.",
    linkLabel: "Explore venue rentals",
    image: { src: treatmentSpace.src, alt: treatmentSpace.alt, temporaryId: "treatment-space" },
  },
];

export function offeringById(id: string) {
  return BASECAMP_OFFERINGS.find((offering) => offering.id === id);
}
