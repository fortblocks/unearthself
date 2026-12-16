import { createFileRoute } from "@tanstack/react-router";
import { AudiencePage } from "@/components/site/AudiencePage";

export const Route = createFileRoute("/for/families")({
  component: FamiliesLander,
  head: () => ({
    meta: [
      { title: "Badlands Bootcamp for families - Unearth Self" },
      {
        name: "description",
        content:
          "A three-day, two-night expedition for families of 6 to 24. Share new experiences and create memories across generations in the Drumheller Badlands.",
      },
    ],
  }),
});

function FamiliesLander() {
  return (
    <AudiencePage
      word="Families"
      eyebrow="More than a family getaway"
      lede="Step away from everyday routines and make space for something different. Share new experiences, discover one another in unexpected ways and create memories across generations."
      heroImage="/images/exp-canyon.jpg"
      heroAlt="A wide Badlands canyon of banded rock under a warm evening sky"
      introLabel="What families take away"
      introHeading="Shared adventures. Different generations. Memories that last."
      intro={[
        "The best family memories often happen when we step outside the familiar and experience something together.",
        "Badlands Bootcamp is a three-day, two-night expedition for families of 6–24 people, designed to bring different generations together through shared challenges, discovery and connection. Set in the extraordinary landscape of the Badlands, the experience creates opportunities to play, explore, adapt and spend meaningful time together beyond the routines and roles of everyday family life.",
        "Whether you're bringing grandparents, parents, siblings, teenagers or extended family together, the experience offers a chance to see one another differently, appreciate what each generation brings and create stories you'll continue to share long after the journey ends.",
      ]}
      outcomes={[
        {
          title: "Play",
          lead: "Rediscover the joy of being together.",
          paragraphs: [
            "As families grow and generations change, it's easy for time together to become centred around routines, responsibilities and familiar roles.",
            "Play creates a different kind of space. It invites everyone to let go of expectations, try something new, be a little more spontaneous and enjoy one another without needing to get everything right.",
            "Whether you're laughing, experimenting or taking on a shared challenge, play gives everyone a chance to participate and contribute in their own way.",
          ],
          image: "/images/audience/friends-canyon-trail.jpg",
          alt: "Six people walking a canyon trail together, some with an arm around a companion",
        },
        {
          title: "Self-awareness",
          lead: "See yourself — and one another — differently.",
          paragraphs: [
            "We often fall into familiar roles within our families. The responsible one, the adventurous one, the quiet one, the one who always takes charge.",
            "Stepping outside those patterns creates an opportunity to notice how we show up with one another and how our assumptions shape the way we relate.",
            "Discover different sides of the people you know best, and perhaps a few things about yourself along the way.",
          ],
          image: "/images/audience/friends-hoodoo-ledge.jpg",
          alt: "Five people sitting close together on a ledge above a river winding through the Badlands",
        },
        {
          title: "Adaptability",
          lead: "Discover new ways of navigating things together.",
          paragraphs: [
            "Different generations bring different perspectives, preferences and ways of approaching the world. Sometimes those differences are what make family life interesting; sometimes they can make it challenging.",
            "Shared experiences create opportunities to practise being flexible, trying another approach and making room for different ideas and abilities.",
            "Learn to navigate the unexpected together, appreciate different strengths and discover how much you can accomplish when everyone has something to contribute.",
          ],
          image: "/images/audience/crews-coulee-route.jpg",
          alt: "Six people with backpacks walking a dirt track between banded Badlands slopes",
        },
        {
          title: "Connection",
          lead: "Strengthen the bonds that bring generations together.",
          paragraphs: [
            "Time spent in the same room isn't always the same as meaningful time together.",
            "Shared experiences create opportunities to connect beyond everyday conversations and familiar family roles. They invite people to listen, collaborate, support one another and appreciate the different perspectives each generation brings.",
            "Build new shared memories, deepen existing relationships and create moments that become part of your family's story.",
          ],
          image: "/images/bootcamp-crew.jpg",
          alt: "Four people with backpacks walking together down a canyon track",
        },
        {
          title: "Restoration",
          lead: "Slow down, recharge and take care of yourself, too.",
          paragraphs: [
            "Family time can often revolve around responsibilities, routines and looking after everyone else. A little time away creates space to put those demands aside and reconnect with yourself as well as the people you love.",
            "At Basecamp, enjoy the restorative benefits of our Thermal Therapy Circuit, alternating between the infrared sauna and cold plunge, complemented by individual body treatments including relaxation and lymphatic massage. It's an opportunity for everyone to slow down, release tension and enjoy a little time being looked after.",
            "Sometimes the best way to reconnect with one another is to take a moment to reconnect with yourself.",
          ],
          image: "/images/basecamp/lounge.jpg",
          alt: "Unoccupied Basecamp lounge with a terracotta plaster wall, light wood floor, and warm seating",
        },
        {
          title: "Presence",
          lead: "Make the most of the time you have together.",
          paragraphs: [
            "Life moves quickly. Between work, school, responsibilities and competing demands, it's easy for family time to become something squeezed between everything else.",
            "The Badlands offer a chance to slow down, step away from distractions and become more engaged with the people and place around you.",
            "Take in the landscape, enjoy the small moments and give one another the attention that everyday life doesn't always allow.",
          ],
          image: "/images/hero-badlands-dusk.jpg",
          alt: "A wide view of the Badlands under a deep orange dusk sky",
        },
      ]}
      extend={{
        image: "/images/exp-hoodoos.jpg",
        alt: "Layered Badlands hills under an orange dusk sky, with a few spruce trees in the coulees",
        heading: "Make more room for adventure.",
        paragraphs: [
          "Give your family more time to explore, reconnect and make memories. Extend your stay with another day in the Valley, create time for a special family gathering, or book a Basecamp space in The Studio or The Commons to bring everyone together.",
          "Build an itinerary around the kind of time you want to share.",
        ],
        cta: "Build retreat",
        to: "/builder",
      }}
      haven={{
        image: "/images/haven/hidden-hollow/hidden-hollow-01.jpg",
        alt: "A made bed in a Haven suite, seen through an open doorway",
        heading: "The Haven",
        paragraphs: [
          "Make your family getaway feel like home. Choose from four on-site suites at The Haven — a place to rest, recharge and settle in between adventures, right in downtown Drumheller.",
          "Additional accommodation for larger groups is available through our nearby hotel partner, Canalta.",
        ],
        cta: "Explore the Haven",
        to: "/haven",
      }}
    />
  );
}
