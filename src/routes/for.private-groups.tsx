import { createFileRoute } from "@tanstack/react-router";
import { AudiencePage } from "@/components/site/AudiencePage";

export const Route = createFileRoute("/for/private-groups")({
  component: PrivateGroupsLander,
  head: () => ({
    meta: [
      { title: "Badlands Bootcamp for private groups - Unearth Self" },
      {
        name: "description",
        content:
          "A three-day, two-night expedition for private groups of 6 to 24. More adventure, more time to reconnect, in the Drumheller Badlands.",
      },
    ],
  }),
});

function PrivateGroupsLander() {
  return (
    <AudiencePage
      word="Private groups"
      eyebrow="More than a group getaway"
      lede="Bring your people together for something different. More adventure, more laughter, more time to reconnect and a few stories you'll be telling for years."
      heroImage="/images/hero-badlands-dusk.jpg"
      heroAlt="A wide view of the Badlands under a deep orange dusk sky"
      introLabel="Make it a getaway to remember"
      introHeading="Good people. Great adventures. Stories worth sharing."
      intro={[
        "Getting everyone together is one thing. Creating an experience everyone will remember is another.",
        "Badlands Bootcamp is a three-day, two-night expedition for private groups of 6–24 people, designed to bring people together through adventure, playful challenges, discovery and time to reconnect. Whether you're planning a bachelorette or stag celebration, a women's getaway, a mums' retreat, a friends' weekend or an outing for your club or affinity group, we've created an experience that takes the pressure out of planning every detail.",
        "Step away from the usual options and enjoy a getaway with a little more imagination. Laugh, explore, try something unexpected and make the most of being together — with the extraordinary Badlands as your backdrop.",
      ]}
      outcomes={[
        {
          title: "Play",
          lead: "Let loose, laugh more and try something different.",
          paragraphs: [
            "Sometimes the best thing a group can do is stop taking everything so seriously.",
            "Play brings out spontaneity, creativity and a willingness to try things you might not normally attempt. It's an invitation to be a little bold, embrace the unexpected and enjoy the ridiculous moments along the way.",
            "No experience required. Just a willingness to join in, have fun and see where the adventure takes you.",
          ],
          image: "/images/audience/friends-canyon-trail.jpg",
          alt: "Six people walking a canyon trail together, some with an arm around a companion",
        },
        {
          title: "Self-discovery",
          lead: "Step outside your usual roles and rediscover yourself.",
          paragraphs: [
            "It's easy to get caught up in the familiar routines and responsibilities of everyday life. A change of scenery can make room for a different perspective.",
            "Through new experiences and playful challenges, you have the opportunity to discover how you respond to the unexpected, try something outside your comfort zone and see a different side of yourself.",
            "Come as you are. Leave with a few new stories — and perhaps a new perspective.",
          ],
          image: "/images/exp-rolling.jpg",
          alt: "Rolling pale Badlands hills in low golden light, with no one in the frame",
        },
        {
          title: "Adaptability",
          lead: "Embrace the unexpected and see where it takes you.",
          paragraphs: [
            "Not everything goes to plan. Sometimes that's where the best moments begin.",
            "Shared challenges invite you to improvise, rethink your approach and make the most of whatever comes your way. There's room to experiment, be resourceful and discover that things can be even better when you let go of the original plan.",
            "A little unpredictability can make a great adventure.",
          ],
          image: "/images/exp-canyon.jpg",
          alt: "A wide Badlands canyon of banded rock under a warm evening sky",
        },
        {
          title: "Connection",
          lead: "Bring your people closer through shared experiences.",
          paragraphs: [
            "Whether it's a long-standing friendship, a close-knit club or a group of people coming together for the first time, shared experiences create a different kind of connection.",
            "Laugh together, take on challenges, discover new things about one another and make memories that belong to the whole group.",
            "It's about more than spending time in the same place. It's about having something meaningful and memorable to share.",
          ],
          image: "/images/audience/teams-map-huddle.jpg",
          alt: "Six people in warm jackets gathered around a paper map on a sandstone ledge above the Badlands",
        },
        {
          title: "Restoration",
          lead: "A little adventure. A little indulgence. A proper reset.",
          paragraphs: [
            "A great getaway should leave you feeling better than when you arrived. Alongside the adventure and laughter, make time to slow down, unwind and let yourself be looked after for a change.",
            "At Basecamp, experience the restorative benefits of our Thermal Therapy Circuit, moving between the infrared sauna and cold plunge, complemented by individual body treatments including relaxation and lymphatic massage. Release tension, recharge your energy and enjoy some well-deserved time out.",
            "Because getting together should be about enjoying yourselves — and that includes taking care of yourselves, too.",
          ],
          image: "/images/basecamp/lounge.jpg",
          alt: "Unoccupied Basecamp lounge with a terracotta plaster wall, light wood floor, and warm seating",
        },
        {
          title: "Presence",
          lead: "Press pause and enjoy being here.",
          paragraphs: [
            "Between work, responsibilities and the constant pull of everyday life, it's easy to forget to stop and enjoy the moment.",
            "The Badlands offer a spectacular setting to slow down, take in your surroundings and be fully present with the people you're with.",
            "Put the usual distractions aside, enjoy the experience and give yourself permission to make the most of this time away.",
          ],
          image: "/images/audience/friends-hoodoo-ledge.jpg",
          alt: "Five people sitting on a ledge, looking over a river valley in the Badlands at dusk",
        },
      ]}
      extend={{
        image: "/images/exp-hoodoos.jpg",
        alt: "Layered Badlands hills under an orange dusk sky, with a few spruce trees in the coulees",
        heading: "Make it your own.",
        paragraphs: [
          "Want to turn your getaway into something even bigger? Add another day to explore more of the Valley, create time for a special celebration or group gathering, or book a Basecamp space in The Studio or The Commons for your own private session.",
          "Build an itinerary around your group, your interests and the kind of memories you want to make.",
        ],
        cta: "Build retreat",
        to: "/builder",
      }}
      haven={{
        image: "/images/haven/hidden-hollow/hidden-hollow-01.jpg",
        alt: "A made bed in a Haven suite, seen through an open doorway",
        heading: "The Haven",
        paragraphs: [
          "Make your getaway feel like home. Choose from four on-site suites at The Haven — a place to rest, recharge and settle in between adventures, right in downtown Drumheller.",
          "Additional accommodation for larger groups is available through our nearby hotel partner, Canalta.",
        ],
        cta: "Explore the Haven",
        to: "/haven",
      }}
    />
  );
}
