import { createFileRoute } from "@tanstack/react-router";
import { getPublicProjectSettings } from "../server/sen/app.server.js";
import { renderDocument } from "../server/sen/documents.server.js";

export const Route = createFileRoute("/roadmap")({
  head: () => ({ meta: [
    { title: "Roadmap công khai | SEN Wallet" },
    { name: "description", content: "Public Sale SWC 01–25/02/2027 và kế hoạch phân bổ trong 12 tháng sau niêm yết." },
    { property: "og:title", content: "Roadmap công khai | SEN Wallet" },
    { property: "og:description", content: "Các mốc công khai của SEN Wallet Coin." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  server: { handlers: { GET: async () => new Response(
    renderDocument("roadmap", await getPublicProjectSettings()),
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  ) } },
});