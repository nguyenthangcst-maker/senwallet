import { createFileRoute } from "@tanstack/react-router";
import page from "../server/sen/page.html?raw";

// The wallet is the original single-page app, served as-is; it talks to /api/*.
export const Route = createFileRoute("/")({
  head: () => ({ meta: [{ title: "SEN Wallet" }, { name: "description", content: "Global custodial wallet with USDT BEP20 transfers, tasks and SuperNode rewards." }, { property: "og:title", content: "SEN Wallet" }, { property: "og:description", content: "Global wallet, tasks and SuperNode rewards." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }),
  server: {
    handlers: {
      GET: () =>
        new Response(page, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "same-origin",
          },
        }),
    },
  },
});
