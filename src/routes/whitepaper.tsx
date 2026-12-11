import { createFileRoute } from "@tanstack/react-router";
import { getPublicProjectSettings } from "../server/sen/app.server.js";
import { renderDocument } from "../server/sen/documents.server.js";

export const Route = createFileRoute("/whitepaper")({
  head: () => ({ meta: [
    { title: "SWC Whitepaper | SEN Wallet" },
    { name: "description", content: "500,000 SWC total supply, allocation and Public Sale on 01–25 February 2027." },
    { property: "og:title", content: "SWC Whitepaper | SEN Wallet" },
    { property: "og:description", content: "SWC plan and share holder allocation." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  server: { handlers: { GET: async () => new Response(
    renderDocument("whitepaper", await getPublicProjectSettings()),
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  ) } },
});