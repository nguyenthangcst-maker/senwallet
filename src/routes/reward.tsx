import { createFileRoute } from "@tanstack/react-router";
import { SEN_LOGO } from "../server/sen/brand.js";

export const Route = createFileRoute("/reward")({
  server: { handlers: { GET: ({ request }) => {
    const token = new URL(request.url).searchParams.get("token") || "";
    const safeToken = /^[a-f0-9]{48}$/.test(token) ? token : "";
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shortlink Reward | SEN Wallet</title><link rel="icon" href="/favicon.png"><style>body{background:#0b0e11;color:#eaecef;font:16px/1.6 system-ui;margin:0;display:grid;min-height:100vh;place-items:center}main{background:#161b22;border:1px solid #252c37;border-radius:14px;padding:32px;max-width:460px;margin:20px}img{width:40px;height:40px;border-radius:50%}a{color:#f5b800}button{background:#f5b800;color:#161b22;border:0;border-radius:8px;padding:12px 20px;font:inherit;cursor:pointer}</style></head><body><main><img src="${SEN_LOGO}" alt=""><h1>Shortlink reward</h1><p id="status" role="status">Checking your reward…</p><button id="claim" hidden>Claim reward</button><p><a href="/">Back to SEN Wallet</a></p></main><script>
const status=document.getElementById('status'),button=document.getElementById('claim');
async function claim(){button.hidden=true;try{const r=await fetch('/api/shortlink/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:'${safeToken}'})});const j=await r.json();status.textContent=r.ok?'Reward credited. Return to your wallet to see your balance.':j.error;if(!r.ok)button.hidden=false}catch{status.textContent='Cannot reach the server. Please try again.';button.hidden=false}}
button.addEventListener('click',claim);claim();
</script></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } });
  } } },
});
