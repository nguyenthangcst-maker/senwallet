import { createFileRoute } from "@tanstack/react-router";
import { getPublicProjectSettings } from "../server/sen/app.server.js";
import { renderDocument } from "../server/sen/documents.server.js";

export const Route = createFileRoute("/whitepaper")({
  head: () => ({ meta: [
    { title: "Sách trắng SWC | SEN Wallet" },
    { name: "description", content: "Tổng cung 500.000 SWC, phân bổ và Public Sale 01–25/02/2027." },
    { property: "og:title", content: "Sách trắng SWC | SEN Wallet" },
    { property: "og:description", content: "Kế hoạch SWC và phân bổ cho người nắm giữ shares." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  server: { handlers: { GET: async () => new Response(
    renderDocument("whitepaper", await getPublicProjectSettings()),
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  ) } },
});