/**
 * Client-safe staff desk server function.
 * Top level imports nothing Node-only. The handler loads the server module.
 */

import { createServerFn } from "@tanstack/react-start";

export const createStaffTestCardOnDesk = createServerFn({
  method: "POST",
}).handler(async () => {
  const { runStaffTestCardOnDesk } = await import("./hunter-staff-desk-server.ts");
  return runStaffTestCardOnDesk();
});
