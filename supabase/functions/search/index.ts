// Fonction Supabase "search" : recherche de sociétés cotées par nom ou ticker (source : Yahoo Finance).
// À déployer dans Supabase > Edge Functions > Deploy a new function > Via Editor, nom : search
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const { q } = await req.json();
    if (!q || String(q).trim().length < 2) return json([]);
    const url = "https://query2.finance.yahoo.com/v1/finance/search?quotesCount=10&newsCount=0&listsCount=0&lang=fr-FR&q=" +
      encodeURIComponent(String(q).trim());
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Accept": "application/json" } });
    if (!r.ok) return json({ error: `Yahoo ${r.status}` }, 502);
    const data = await r.json();
    const out = (data.quotes || [])
      .filter((x: any) => x.symbol && (x.quoteType === "EQUITY" || x.quoteType === "ETF"))
      .map((x: any) => ({ ticker: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange || "" }));
    return json(out);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}
