import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { runTick } from "../../../server/sen/app.server.js";

// Called every minute by the scheduler: deposits, withdrawals, rewards, wallet collection.
export const Route = createFileRoute("/api/public/tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const result = await runTick();
        return Response.json({ ok: true, skipped: "skipped" in result });
      },
    },
  },
});
