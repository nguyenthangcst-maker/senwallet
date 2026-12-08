import { createFileRoute } from "@tanstack/react-router";
import page from "../server/sen/page.html?raw";

// The wallet is the original single-page app, served as-is; it talks to /api/*.
export const Route = createFileRoute("/")({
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
