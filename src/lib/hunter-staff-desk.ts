import { createServerFn } from "@tanstack/react-start";
import { requireStaffSession } from "./staff-session.ts";

const DESK_TEST_CARD_ERROR = "Could not create the staff test card.";

/**
 * Staff desk button. No address argument. The staff session check is requireStaffSession.
 * The card is filed by createDeskStaffTestCard. This does not call the public test-card route.
 */
export async function runStaffTestCardOnDesk() {
  try {
    await requireStaffSession();
    const { createDeskStaffTestCard } = await import("./hunter-staff-test.ts");
    return await createDeskStaffTestCard();
  } catch (error) {
    const message =
      error instanceof Error && error.message === "Unauthorized"
        ? "Unauthorized"
        : DESK_TEST_CARD_ERROR;
    return { ok: false as const, error: message };
  }
}

export const createStaffTestCardOnDesk = createServerFn({
  method: "POST",
}).handler(runStaffTestCardOnDesk);
