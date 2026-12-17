export type OfferingRoute =
  | "/basecamp/treatments"
  | "/basecamp/classes"
  | "/packages"
  | "/basecamp/host-a-workshop"
  | "/basecamp/venue-rentals";

export type OfferingImage = {
  src: string;
  alt: string;
};

/** Lounge photograph on the Basecamp hero and the treatments menu. */
export const LOUNGE_IMAGE: OfferingImage = {
  src: "/images/basecamp/lounge.jpg",
  alt: "Warm terracotta Basecamp lounge with a sectional, woven poufs, and low seating",
};

/** Reception photograph on Private Venue Rentals and the treatments menu. */
export const RECEPTION_IMAGE: OfferingImage = {
  src: "/images/basecamp/reception.jpg",
  alt: "Basecamp reception with a lit merchandise counter, a lounge chair, and a terracotta wall",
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

/** Five Basecamp offerings, in the locked order. Retreat Builder is a second link on packages, not a sixth button. */
export const BASECAMP_OFFERINGS: BasecampOffering[] = [
  {
    id: "treatments",
    title: "Treatments & Thermal Circuit",
    to: "/basecamp/treatments",
    summary:
      "Move between deep heat, cold immersion and red light in our Thermal Circuit, including infrared sauna, Himalayan salt sauna and cold plunge. Add bodywork, massage or another treatment to your visit.",
    linkLabel: "Explore wellness",
    image: {
      src: "/images/basecamp/spa-room.jpg",
      alt: "Basecamp spa room with a freestanding white bath, wooden sauna, shower, fireplace, and wave mural",
    },
  },
  {
    id: "classes",
    title: "Classes & Workshops",
    to: "/basecamp/classes",
    summary:
      "From movement and meditation to creative workshops and shared learning, discover opportunities to explore new interests, develop skills and connect with others. Our programme of classes and workshops is coming soon.",
    linkLabel: "Explore classes",
    image: {
      src: "/images/basecamp/lounge.jpg",
      alt: "Basecamp lounge used for classes and workshops",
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
      src: "/images/basecamp/host-a-workshop.jpg",
      alt: "Warm terracotta-lit Basecamp lounge and gathering space with low seating and floor cushions",
    },
  },
  {
    id: "venue",
    title: "Private Venue Rentals",
    to: "/basecamp/venue-rentals",
    summary:
      "Set the scene for something memorable, from corporate gatherings and seminars to private events and retreats. Basecamp offers a distinctive setting with versatile spaces and wellness facilities to make your event your own.",
    linkLabel: "Explore venue rentals",
    image: RECEPTION_IMAGE,
  },
];

export function offeringById(id: string) {
  return BASECAMP_OFFERINGS.find((offering) => offering.id === id);
}
