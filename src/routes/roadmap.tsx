import { createFileRoute } from "@tanstack/react-router";
import { getPublicProjectSettings } from "../server/sen/app.server.js";
import { renderDocument } from "../server/sen/documents.server.js";

export const Route = createFileRoute("/roadmap")({
  head: () => ({ meta: [
    { title: "Public Roadmap | SEN Wallet" },
    { name: "description", content: "SWC Public Sale on 01–25 February 2027 and allocation for 12 months after listing." },
    { property: "og:title", content: "Public Roadmap | SEN Wallet" },
    { property: "og:description", content: "Public milestones for SEN Wallet Coin." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  server: { handlers: { GET: async () => new Response(
    renderDocument("roadmap", await getPublicProjectSettings()),
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  ) } },
});