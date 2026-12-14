import { assertPublicAnalysis, type PublicSiteAnalysis } from "./public-site-analysis";

const escapeXML = (value: string) =>
  value.replace(/\p{Cc}/gu, " ").replace(/[&<>"']/g, (character) => {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[character] ?? character;
  });
const short = (value: string, limit = 43) => (value.length > limit ? `${value.slice(0, limit - 1)}…` : value);

/** A deterministic, standalone graphic of the public snapshot, never a guessed server topology. */
export function publicSiteArchitectureSVG(analysis: PublicSiteAnalysis): string {
  assertPublicAnalysis(analysis, analysis.requested_url);
  const width = 1200;
  const laneHeight = 194;
  const footerY = 160 + analysis.pages.length * laneHeight;
  const height = footerY + 140;
  const observed = analysis.collection_mode === "provided-html-css" ? "Imported source" : "Observed public source";
  const shapes: string[] = [];
  const text = (x: number, y: number, content: string, size = 13, color = "#475569", weight = 400) =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}">${escapeXML(content)}</text>`;
  const box = (x: number, y: number, w: number, h: number, color: string, dashed = false) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${color}" stroke="#cbd5e1"${dashed ? ' stroke-dasharray="6 5"' : ""}/>`;
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    `<path d="M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}" fill="none" stroke="#94a3b8" stroke-width="2" marker-end="url(#arrow)"/>`;

  shapes.push(text(32, 40, "BombAI · Website architecture", 25, "#0f172a", 700));
  shapes.push(text(32, 67, short(analysis.canonical_url, 125)));
  shapes.push(
    text(32, 94, `${observed} · ${analysis.pages.length} pages · ${analysis.evidence.length} source records`),
  );
  shapes.push(text(32, 128, "WEBSITE", 12, "#9a3412", 700));
  shapes.push(text(320, 128, "COLLECTED PAGES", 12, "#1d4ed8", 700));
  shapes.push(text(750, 128, "DECLARED INTERFACE", 12, "#047857", 700));

  const siteY = 145 + ((analysis.pages.length - 1) * laneHeight) / 2;
  shapes.push(box(32, siteY, 240, 112, "#fff7ed"));
  shapes.push(text(48, siteY + 30, short(new URL(analysis.canonical_url).hostname, 28), 15, "#9a3412", 700));
  shapes.push(text(48, siteY + 56, "Public HTML / declared CSS"));
  shapes.push(
    text(
      48,
      siteY + 81,
      analysis.collection_mode === "provided-html-css"
        ? "URL attribution unverified"
        : "Live collection with source hashes",
      11,
    ),
  );

  analysis.pages.forEach((page, index) => {
    const y = 145 + index * laneHeight;
    shapes.push(line(272, siteY + 56, 320, y + 56));
    shapes.push(box(320, y, 380, 112, "#eff6ff"));
    shapes.push(text(336, y + 28, short(page.title || page.route, 44), 15, "#1e3a8a", 700));
    shapes.push(text(336, y + 54, short(page.route, 49)));
    const evidence = analysis.evidence.find((entry) => entry.id === page.evidence_id);
    shapes.push(
      text(
        336,
        y + 80,
        `Source: ${short(page.evidence_id, 25)} · ${evidence?.status === null ? "imported HTML" : `HTTP ${evidence?.status}`}`,
        11,
      ),
    );
    shapes.push(line(700, y + 56, 750, y + 56));
    shapes.push(box(750, y, 418, 168, "#ecfdf5"));
    const components = page.components
      .slice(0, 6)
      .map((component) => `${component.tag} ×${component.count}`)
      .join(" · ");
    shapes.push(text(766, y + 26, "Page structure and assets", 14, "#065f46", 700));
    shapes.push(text(766, y + 51, short(components || "No semantic components recorded", 55), 12));
    shapes.push(text(766, y + 75, `${page.headings.length} headings · ${page.navigation.length} navigation links`, 12));
    shapes.push(
      text(
        766,
        y + 99,
        `${page.forms.length} form definitions · ${page.buttons.length} buttons · ${page.images.length} images`,
        12,
      ),
    );
    shapes.push(
      text(
        766,
        y + 123,
        `${page.stylesheets?.length ?? 0} CSS references · ${page.script_urls?.length ?? 0} script references`,
        12,
      ),
    );
    const destinations = new Set(
      page.navigation
        .filter((link) => analysis.pages.some((other) => other.url === link.url))
        .map((link) => new URL(link.url).pathname),
    );
    shapes.push(
      text(
        766,
        y + 148,
        short(
          destinations.size
            ? `Links to collected routes: ${[...destinations].join(", ")}`
            : "Other navigation targets remain in the snapshot",
          57,
        ),
        11,
      ),
    );
  });

  shapes.push(box(32, footerY, 1136, 104, "#f8fafc", true));
  shapes.push(text(48, footerY + 29, "UNKNOWN · Private backend architecture", 15, "#334155", 700));
  shapes.push(
    text(
      48,
      footerY + 54,
      "API behavior, authentication internals, databases and deployment topology were not verified.",
    ),
  );
  shapes.push(
    text(
      48,
      footerY + 78,
      "Connections above mean website membership and declared page structure. Forms and scripts were not executed.",
      12,
    ),
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description"><title id="title">${escapeXML(new URL(analysis.canonical_url).hostname)} — public website architecture</title><desc id="description">Collected pages and their declared interface structure. Private backend architecture is unknown. ${escapeXML(observed)}.</desc><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#94a3b8"/></marker></defs><rect width="${width}" height="${height}" rx="16" fill="white"/><g font-family="Arial, sans-serif">${shapes.join("")}</g></svg>`;
}
