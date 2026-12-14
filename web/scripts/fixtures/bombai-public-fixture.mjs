export const SITE_HTML = `<!doctype html><html lang="en"><head><title>Fixture Store</title><link rel="stylesheet" href="/app.css"><script src="/_next/static/chunk.js?build=123"></script><script>const secret = 'DO_NOT_EXPORT_SCRIPT_CONTENT';</script><style>:root { --brand: #2463eb; --radius: 12px; --api-key: DO_NOT_EXPORT_TOKEN; } .cards { display:grid; gap:24px; } @media (max-width:640px) { .cards { grid-template-columns:1fr; } }</style></head><body><header class="site-header"><nav><a href="/catalog">Catalog</a><a href="/about">About</a><a href="/logout">Logout</a><a href="/search?q=DO_NOT_EXPORT_QUERY">Search</a><a href="https://other.example.net/">External</a></nav></header><main><h1>Fixture catalog</h1><section class="cards"><article><h2>Product card</h2><img src="/item.png?token=DO_NOT_EXPORT_IMAGE_QUERY" alt="Product" width="320" height="240"></article></section><form action="/api/search" method="post"><input name="query" required value="DO_NOT_EXPORT_INPUT_VALUE"><input type="hidden" name="token" value="DO_NOT_EXPORT_HIDDEN"><button>Search</button></form></main><footer>Footer</footer></body></html>`;
export const SITE_CSS = `body { font-family: Inter, sans-serif; color:#111827; background-color:#fff; max-width:1200px; } .cards { border-radius:12px; padding:24px; } @font-face { font-family:Inter; font-weight:400; src:url('/font.woff2'); }`;
export async function fixtureResource(url, options = {}) {
  const css = options.kind === "css";
  return {
    url,
    status: 200,
    contentType: css ? "text/css" : "text/html",
    body: css ? SITE_CSS : SITE_HTML,
    bytes: 1000,
  };
}
