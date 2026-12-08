import { createFileRoute } from "@tanstack/react-router";
import { handleApi } from "../../server/sen/app.server.js";

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: ({ request }) => handleApi(request),
      POST: ({ request }) => handleApi(request),
    },
  },
});
