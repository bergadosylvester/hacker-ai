import { parse } from "parse5";
import postcss from "postcss";

import { fetchPublicResource, publicURL } from "./bombai-public-fetch.mjs";
import { createHash } from "node:crypto";

export const PUBLIC_ANALYSIS_VERSION = "bombai.public-site/v1";
const short = (value, max = 120) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const unique = (items) => [...new Set(items)];
const cleanReference = (input, base) => {
  try {
    const url = new URL(input, base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
};
const attrs = (node) => Object.fromEntries((node.attrs ?? []).map((a) => [a.name, a.value]));
function walk(node, visit) {
  visit(node);
  for (const child of node.childNodes ?? []) walk(child, visit);
}
function textContent(node) {
  if (["script", "style", "noscript", "template"].includes(node.tagName)) return "";
  if (node.nodeName === "#text") return node.value ?? "";
  return (node.childNodes ?? []).map(textContent).join(" ");
}
const selectorFor = (node) => {
  const a = attrs(node);
  const id = /^[A-Za-z][\w-]{0,60}$/.test(a.id ?? "") ? `#${a.id}` : "";
  const classes = (a.class ?? "")
    .split(/\s+/)
    .filter((c) => /^[\w-]{1,50}$/.test(c))
    .slice(0, 2)
    .map((c) => `.${c}`)
    .join("");
  return `${node.tagName}${id || classes}`;
};

export function extractPublicPage(html, url, evidenceId) {
  const document = parse(html);
  const headings = [],
    navigation = [],
    buttons = [],
    forms = [],
    images = [],
    stylesheets = [],
    scripts = [],
    landmarks = [],
    inlineStyles = [],
    classes = [],
    tags = [];
  const counts = {};
  let title = "",
    language = "",
    generator = "";
  walk(document, (node) => {
    if (!node.tagName) return;
    const a = attrs(node);
    const tag = node.tagName;
    counts[tag] = (counts[tag] ?? 0) + 1;
    tags.push(tag);
    classes.push(...(a.class ?? "").split(/\s+/).filter((c) => c.length < 100));
    if (tag === "title") title = short(textContent(node), 180);
    if (tag === "html") language = short(a.lang, 30);
    if (tag === "meta" && a.name?.toLowerCase() === "generator") generator = short(a.content, 100);
    if (/^h[1-4]$/.test(tag) && headings.length < 12)
      headings.push({ level: Number(tag[1]), text: short(textContent(node), 100), selector: selectorFor(node) });
    if (["header", "nav", "main", "section", "article", "aside", "footer"].includes(tag) && landmarks.length < 30) {
      const parent = node.parentNode?.tagName ? selectorFor(node.parentNode) : "document";
      landmarks.push({
        tag,
        selector: selectorFor(node),
        parent,
        child_tags: (node.childNodes ?? [])
          .filter((c) => c.tagName && !["script", "style"].includes(c.tagName))
          .slice(0, 12)
          .map((c) => c.tagName),
      });
    }
    if (tag === "a" && navigation.length < 40) {
      const href = cleanReference(a.href, url);
      if (a.href && !a.href.startsWith("#") && href)
        navigation.push({
          label: short(textContent(node) || a["aria-label"], 70),
          url: href,
          same_origin: new URL(href).origin === new URL(url).origin,
          query_removed: !!new URL(a.href, url).search,
        });
    }
    if (tag === "button" && buttons.length < 20)
      buttons.push({ label: short(textContent(node) || a["aria-label"], 70), type: short(a.type || "submit", 20) });
    if (tag === "form" && forms.length < 8) {
      const fields = [];
      walk(node, (field) => {
        if (["input", "select", "textarea"].includes(field.tagName) && fields.length < 20) {
          const f = attrs(field);
          if ((f.type ?? "").toLowerCase() !== "hidden")
            fields.push({
              tag: field.tagName,
              type: short(f.type || "text", 30),
              name: /^[\w-]{0,60}$/.test(f.name ?? "") ? (f.name ?? "") : "",
              required: Object.hasOwn(f, "required"),
            });
        }
      });
      forms.push({
        method: short((a.method || "GET").toUpperCase(), 10),
        action: cleanReference(a.action || url, url),
        fields,
      });
    }
    if (tag === "img" && images.length < 16)
      images.push({
        alt: short(a.alt, 70),
        url: cleanReference(a.src, url),
        width: /^\d{1,5}$/.test(a.width ?? "") ? a.width : "",
        height: /^\d{1,5}$/.test(a.height ?? "") ? a.height : "",
      });
    if (tag === "link" && (a.rel ?? "").split(/\s+/).includes("stylesheet")) {
      const href = cleanReference(a.href, url);
      if (href) stylesheets.push(href);
    }
    if (tag === "script" && a.src) {
      const src = cleanReference(a.src, url);
      if (src) scripts.push(src);
    }
    if (tag === "style" && inlineStyles.length < 8)
      inlineStyles.push(
        (node.childNodes ?? [])
          .map((n) => n.value ?? "")
          .join("")
          .slice(0, 200000),
      );
    if (a.style && inlineStyles.length < 40) inlineStyles.push(`${selectorFor(node)} { ${a.style.slice(0, 2000)} }`);
  });
  if (
    /^(?:(?:error\s*)?(?:401|403|429|503)\b|forbidden\b|just a moment|access denied|attention required|verify (you|your)|captcha|checking your browser)/i.test(
      title,
    )
  )
    throw new Error("The site serves an access or bot challenge; public analysis stopped without bypassing it.");
  const components = Object.entries(counts)
    .filter(([tag]) =>
      [
        "header",
        "nav",
        "section",
        "article",
        "button",
        "form",
        "input",
        "select",
        "textarea",
        "table",
        "img",
        "video",
        "dialog",
        "details",
        "footer",
      ].includes(tag),
    )
    .map(([tag, count]) => ({ tag, count }));
  const assetSignals = scripts.join(" ");
  const technology_signals = [];
  if (generator)
    technology_signals.push({
      name: generator,
      confidence: "observed",
      basis: "HTML generator declaration; not proof of private server topology.",
    });
  for (const [name, pattern] of [
    ["Next.js", /\/_next\//],
    ["Nuxt", /\/_nuxt\//],
    ["WordPress", /\/wp-(?:content|includes)\//],
    ["Shopify", /cdn\.shopify\.com/],
  ])
    if (pattern.test(`${assetSignals} ${stylesheets.join(" ")}`))
      technology_signals.push({ name, confidence: "inferred", basis: "Public asset URL naming pattern." });
  return {
    page: {
      evidence_id: evidenceId,
      url,
      route: new URL(url).pathname,
      title,
      language,
      headings,
      navigation,
      buttons,
      forms,
      images,
      landmarks,
      components,
      stylesheets: unique(stylesheets).slice(0, 12),
      script_urls: unique(scripts).slice(0, 12),
      technology_signals,
    },
    inlineStyles,
    classes: unique(classes),
    tags: unique(tags),
  };
}

export function extractDeclaredStyles(css, reference, observedClasses = [], observedTags = []) {
  const result = { reference, variables: [], rules: [], media_queries: [], font_faces: [], truncated: false };
  const root = postcss.parse(css, { from: undefined });
  const classes = new Set(observedClasses);
  const tags = observedTags.filter((tag) => /^[a-z][\w-]*$/.test(tag)).slice(0, 80);
  const tagPattern = tags.length ? new RegExp(`(^|[\\s,>+~])(${tags.join("|")})(?=[\\s,.#:{>+~]|$)`) : null;
  const relevant = (selector) =>
    /:root|\bhtml\b|\bbody\b/.test(selector) ||
    [...selector.matchAll(/\.([\w-]+)/g)].some((m) => classes.has(m[1])) ||
    !!tagPattern?.test(selector);
  root.walkAtRules((rule) => {
    if (rule.name === "media" && result.media_queries.length < 15) result.media_queries.push(short(rule.params, 180));
    if (rule.name === "font-face" && result.font_faces.length < 8) {
      const properties = {};
      rule.walkDecls((d) => {
        if (["font-family", "font-style", "font-weight"].includes(d.prop)) properties[d.prop] = short(d.value, 150);
      });
      result.font_faces.push(properties);
    }
  });
  let visitedRules = 0;
  root.walkRules((rule) => {
    if (++visitedRules > 5000) {
      result.truncated = true;
      return false;
    }
    if (!relevant(rule.selector)) return;
    const declarations = {};
    rule.walkDecls((d) => {
      if (
        d.prop.startsWith("--") &&
        result.variables.length < 60 &&
        !/secret|token|password|api.?key/i.test(d.prop) &&
        !/url\s*\(/i.test(d.value)
      )
        result.variables.push({ name: short(d.prop, 100), value: short(d.value, 200) });
      if (
        /^(color|background(?:-color)?|font(?:-family|-size|-weight|-style)?|line-height|letter-spacing|display|grid-template-columns|flex-direction|gap|padding(?:-\w+)?|margin(?:-\w+)?|border-radius|max-width|min-width|width|min-height|height|box-shadow|align-items|justify-content)$/.test(
          d.prop,
        ) &&
        !/url\s*\(/i.test(d.value)
      )
        declarations[d.prop] = short(d.value, 200);
    });
    if (Object.keys(declarations).length && result.rules.length < 60)
      result.rules.push({
        selector: short(rule.selector, 250),
        media: rule.parent?.type === "atrule" && rule.parent.name === "media" ? short(rule.parent.params, 180) : "",
        declarations,
      });
    else if (Object.keys(declarations).length) result.truncated = true;
  });
  result.media_queries = unique(result.media_queries);
  return result;
}

export async function analyzePublicWebsite(
  targetInput,
  {
    fetchResource = fetchPublicResource,
    signal = AbortSignal.timeout(45000),
    pause = () => new Promise((resolve) => setTimeout(resolve, 200)),
    followLinks = true,
  } = {},
) {
  const target = publicURL(targetInput).href;
  const report = {
    schema_version: PUBLIC_ANALYSIS_VERSION,
    requested_url: target,
    canonical_url: "",
    captured_at: new Date().toISOString(),
    collection_mode: "public-html-css",
    pages: [],
    styles: [],
    evidence: [],
    gaps: [
      "No authenticated pages, private source, database schema or deployment configuration were accessed.",
      "JavaScript was not executed; screenshots, computed styles, hidden UI states and runtime API response schemas were not collected.",
    ],
    skipped_routes: [],
  };
  const first = await fetchResource(target, { allowCanonicalRedirect: true, signal });
  report.canonical_url = first.url;
  const origin = new URL(first.url).origin;
  const queue = [first.url];
  const visited = new Set();
  const stylesheets = new Set();
  const classes = new Set();
  const tags = new Set();
  let initial = first;
  while (queue.length && report.pages.length < 4) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);
    let resource;
    try {
      resource = initial ?? (await fetchResource(url, { origin, signal }));
      initial = null;
    } catch (error) {
      report.gaps.push(`Page ${url} was not collected: ${error.message}`);
      continue;
    }
    if (report.pages.some((page) => page.url === resource.url)) continue;
    const id = `page-${report.pages.length + 1}`;
    let extracted;
    try {
      extracted = extractPublicPage(resource.body, resource.url, id);
    } catch (error) {
      if (!report.pages.length) throw error;
      report.gaps.push(`${url}: ${error.message}`);
      continue;
    }
    const page = extracted.page;
    report.pages.push(page);
    report.evidence.push({
      id,
      url: resource.url,
      status: resource.status,
      content_type: resource.contentType,
      sha256: createHash("sha256").update(resource.body).digest("hex"),
    });
    for (const c of extracted.classes) classes.add(c);
    for (const tag of extracted.tags) tags.add(tag);
    for (const href of page.stylesheets) if (new URL(href).origin === origin) stylesheets.add(href);
    for (let i = 0; i < extracted.inlineStyles.length && report.styles.length < 8; i++) {
      try {
        report.styles.push(
          extractDeclaredStyles(
            extracted.inlineStyles[i],
            `${id}:inline-style-${i + 1}`,
            extracted.classes,
            extracted.tags,
          ),
        );
      } catch {
        report.gaps.push(`An inline style block in ${id} could not be parsed.`);
      }
    }
    for (const link of page.navigation) {
      if (
        !link.same_origin ||
        /\.(?:pdf|zip|png|jpe?g|svg|gif|webp|mp[34]|exe|dmg|xml|json|css|js)$/i.test(new URL(link.url).pathname)
      )
        continue;
      if (link.query_removed) {
        report.skipped_routes.push(link.url);
        continue;
      }
      if (!followLinks) {
        report.skipped_routes.push(link.url);
        continue;
      }
      if (
        /\/(?:logout|signout|delete|remove|unsubscribe|checkout|cart\/add)(?:\/|$)/i.test(new URL(link.url).pathname)
      ) {
        report.skipped_routes.push(link.url);
        continue;
      }
      if (!visited.has(link.url) && !queue.includes(link.url) && queue.length < 40) queue.push(link.url);
    }
    await pause();
  }
  if (
    !report.pages.length ||
    !report.pages.some((p) => p.headings.length || p.landmarks.length || p.navigation.length || p.forms.length)
  )
    throw new Error(
      "The public HTML contains insufficient structure. A browser-enabled collection or supplied screenshots/source is needed; no generic reconstruction prompt was generated.",
    );
  for (const url of followLinks ? [...stylesheets].slice(0, 4) : []) {
    try {
      const resource = await fetchResource(url, { kind: "css", origin, signal });
      const id = `css-${report.evidence.filter((e) => e.id.startsWith("css-")).length + 1}`;
      report.styles.push(extractDeclaredStyles(resource.body, id, [...classes], [...tags]));
      report.evidence.push({
        id,
        url: resource.url,
        status: resource.status,
        content_type: resource.contentType,
        sha256: createHash("sha256").update(resource.body).digest("hex"),
      });
    } catch (error) {
      report.gaps.push(`Stylesheet ${url} was not collected: ${error.message}`);
    }
    await pause();
  }
  if (queue.length)
    report.gaps.push(`Collection was limited to four pages; ${queue.length} discovered routes were not fetched.`);
  if (stylesheets.size > 4) report.gaps.push("Only the first four same-origin external stylesheets were collected.");
  if (report.pages.some((p) => p.stylesheets.some((url) => new URL(url).origin !== origin)))
    report.gaps.push("External-origin stylesheets were inventoried but not fetched.");
  report.gaps.push(
    "Form definitions are observed HTML only; forms were never submitted. Script URLs are inventory signals; script source and API responses were not fetched.",
  );
  report.gaps.push(
    "Reference URL queries/fragments were removed. Parameterized links, CSS imports and script-loaded styles were not followed; CSS rule samples are bounded and are not computed styles.",
  );
  return report;
}

/** Parse supplied public page source without making any outbound requests. */
export async function analyzeSavedPublicPage(targetInput, html, { signal } = {}) {
  if (typeof html !== "string" || !html.trim() || Buffer.byteLength(html, "utf8") > 2_000_000)
    throw new Error("Choose a nonempty HTML file no larger than 2 MB.");
  if (signal?.aborted) throw new Error("Saved-page analysis was cancelled.");
  const target = publicURL(targetInput).href;
  const report = await analyzePublicWebsite(target, {
    signal,
    followLinks: false,
    pause: async () => undefined,
    fetchResource: async (url) => {
      // Even if collection changes later, imported source can never trigger a fetch.
      if (url !== target) throw new Error("Only the supplied HTML page is available.");
      return { url: target, status: null, contentType: "text/html", body: html };
    },
  });
  report.collection_mode = "provided-html-css";
  for (const evidence of report.evidence) evidence.acquisition = "operator-provided";
  report.gaps.unshift(
    "This snapshot was imported from operator-provided HTML. Its URL is an operator attribution, not an independently verified live response. HTTP status is unknown; no website requests were made during import.",
    "Only this saved page and its inline styles were parsed. Linked pages, external CSS, images, scripts and local saved-page asset folders were not opened or fetched.",
  );
  return report;
}
