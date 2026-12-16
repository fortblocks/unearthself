import { createFileRoute } from "@tanstack/react-router";
import { AudiencePage } from "@/components/site/AudiencePage";

export const Route = createFileRoute("/for/teams")({
  component: TeamsLander,
  head: () => ({
    meta: [
      { title: "Badlands Bootcamp for teams - Unearth Self" },
      {
        name: "description",
        content:
          "A three-day, two-night expedition for teams of 6 to 24. Step outside the usual working environment and discover new perspectives on how your team responds, adapts and works together. Drumheller.",
      },
    ],
  }),
});

function TeamsLander() {
  return (
    <AudiencePage
      word="Teams"
      eyebrow="More than another offsite"
      lede="Step outside the usual working environment. Through shared challenges and exploration, discover new perspectives on how your team responds, adapts and works together."
      heroImage="/images/exp-hoodoos.jpg"
      heroAlt="Layered Badlands hills under an orange dusk sky, with a few spruce trees in the coulees"
      introLabel="What teams take away"
      introHeading="Shared challenges. New perspectives. A different way of working together."
      intro={[
        "Step away from familiar roles and routines, and give your team the opportunity to see one another differently.",
        "Badlands Bootcamp is a three-day, two-night expedition for teams of 6–24 people, designed to take colleagues beyond their familiar working environment and into shared experiences of challenge, discovery and connection. Through playful experimentation, changing conditions, community encounters and moments of embodied presence, participants have opportunities to recognise their automatic responses, explore different ways of adapting, appreciate the contributions of others and engage more fully with the people around them. These experiences create space to develop greater self-awareness, flexibility and connection — capacities that can support how people communicate, collaborate and navigate challenges when they return to work.",
      ]}
      outcomes={[
        {
          title: "Play",
          lead: "Make room for creativity, contribution and new ideas.",
          paragraphs: [
            "When the pressure to get things right is set aside, people can become more willing to experiment, contribute and explore possibilities.",
            "Play invites teams to loosen familiar roles, take creative risks and approach challenges with curiosity rather than the need for a perfect answer. It creates opportunities to be more spontaneous, bold and expressive, while discovering how much more enjoyable collaboration can be when people feel free to participate.",
          ],
          image: "/images/audience/teams-map-huddle.jpg",
          alt: "Six people in warm jackets gathered around a paper map on a sandstone ledge above the Badlands",
        },
        {
          title: "Self-awareness",
          lead: "Recognise the patterns behind the way you work.",
          paragraphs: [
            "We all develop familiar ways of responding to pressure, uncertainty and the people around us. But how often do we stop to notice them?",
            "Step outside the usual working environment and those patterns can become easier to recognise. Participants have the opportunity to notice their automatic responses, question familiar assumptions and develop a clearer understanding of how they show up within a group.",
            "The first step towards changing how you respond is recognising what you're already doing.",
          ],
          image: "/images/exp-rolling.jpg",
          alt: "Rolling pale Badlands hills in low golden light, with no one in the frame",
        },
        {
          title: "Adaptability",
          lead: "Find more ways to respond when things change.",
          paragraphs: [
            "Plans shift. Information is incomplete. The expected approach doesn't always work.",
            "Adaptability is not simply about coping with change. It's about recognising when your current response isn't working and being willing to try another way.",
            "Through experiences that call for experimentation and adjustment, participants practise staying open, reconsidering their approach and responding with greater flexibility when conditions change.",
          ],
          image: "/images/audience/crews-coulee-route.jpg",
          alt: "Six people with backpacks walking a dirt track between banded Badlands slopes",
        },
        {
          title: "Connection",
          lead: "Build stronger relationships through shared experience.",
          paragraphs: [
            "Working alongside someone doesn't always mean feeling connected to them. Stronger relationships develop when people have the opportunity to see beyond their usual roles, recognise different strengths and contribute in new ways.",
            "Shared experiences create opportunities to practise listening, communication and mutual support — building a greater appreciation of what each person brings to the group.",
          ],
          image: "/images/bootcamp-crew.jpg",
          alt: "Four people with backpacks walking away down a canyon track in the Badlands",
        },
        {
          title: "Restoration",
          lead: "Step away from the demands of work and make space to reset.",
          paragraphs: [
            "Constant demands, competing priorities and the pace of working life leave little room to pause. Restoration creates an opportunity to step out of that cycle, slow down and reconnect with yourself beyond your usual working role.",
            "At Basecamp, experience the restorative benefits of our Thermal Therapy Circuit, moving between the infrared sauna and cold plunge, complemented by individual body treatments including relaxation and lymphatic massage. Release tension, settle your mind and give yourself space to absorb the experience.",
            "Return to work with renewed energy, perspective and a little more room to breathe.",
          ],
          image: "/images/basecamp/lounge.jpg",
          alt: "Unoccupied Basecamp lounge with a terracotta plaster wall, light wood floor, and warm seating",
        },
        {
          title: "Presence",
          lead: "Be more engaged with the moment and the people around you.",
          paragraphs: [
            "In the pace of everyday work, it's easy to become absorbed in what's next, distracted by competing demands or disconnected from the experience in front of us.",
            "Moments of embodied presence invite participants to slow down, pay attention and engage more fully with their surroundings and one another. It's an opportunity to step out of autopilot, reconnect with the present and bring greater awareness to how they experience the world around them.",
          ],
          image: "/images/audience/friends-hoodoo-ledge.jpg",
          alt: "Five people sitting on a ledge, looking over a river valley in the Badlands at dusk",
        },
      ]}
      extend={{
        image: "/images/basecamp/building.jpg",
        alt: "The Basecamp building on a Drumheller street, dark brick with a rust-coloured bay and the mark above the door",
        heading: "Extend or customize your retreat.",
        paragraphs: [
          "Give your team more time to put ideas into action. Extend your retreat with a dedicated strategy day, book a Basecamp space in The Studio or The Commons for a working session, coordinate a branded event, or add another day to explore more of the Valley.",
          "Build an itinerary around what your team needs.",
        ],
        cta: "Build retreat",
        to: "/builder",
      }}
      haven={{
        image: "/images/haven/hidden-hollow/hidden-hollow-01.jpg",
        alt: "A made bed in a Haven suite, seen through an open doorway",
        heading: "The Haven",
        paragraphs: [
          "Make your retreat a getaway. Choose from four on-site suites, your place to rest, recharge and settle in between expeditions. Located downtown Drumheller.",
          "Additional accommodations available for bigger groups through our hotel partner, Canalta.",
        ],
        cta: "Explore the Haven",
        to: "/haven",
      }}
    />
  );
}
