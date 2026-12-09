import { createAnalyzerServer } from "./bombai-analyzer-server.mjs";
import {
  analyzePublicWebsite,
  analyzeSavedPublicPage,
  extractDeclaredStyles,
  extractPublicPage,
} from "./bombai-public-analysis.mjs";
import {
  canonicalRedirectAllowed,
  fetchPublicResource,
  isPublicIPv4,
  privateTargetsAllowed,
  PublicNetworkError,
  PublicResourceError,
  publicURL,
  resolvePublicIPv4,
  setPrivateTargetsAllowed,
} from "./bombai-public-fetch.mjs";
import { fixtureResource, SITE_HTML } from "./fixtures/bombai-public-fixture.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import test from "node:test";

test("public collector extracts concrete structure without exporting input values, hidden fields or script contents", () => {
  const { page, inlineStyles } = extractPublicPage(SITE_HTML, "https://example.org/", "page-1");
  assert.equal(page.title, "Fixture Store");
  assert.equal(page.headings[0].text, "Fixture catalog");
  assert.ok(page.landmarks.some((node) => node.tag === "section" && node.selector === "section.cards"));
  assert.equal(page.forms[0].method, "POST");
  assert.deepEqual(page.forms[0].fields, [{ tag: "input", type: "text", name: "query", required: true }]);
  assert.equal(page.technology_signals[0].name, "Next.js");
  assert.equal(page.technology_signals[0].confidence, "inferred");
  assert.ok(!JSON.stringify(page).includes("DO_NOT_EXPORT"));
  const styles = extractDeclaredStyles(inlineStyles[0], "page-1:inline-style", ["cards"], ["body", "section"]);
  assert.ok(styles.variables.some((v) => v.name === "--brand" && v.value === "#2463eb"));
  assert.ok(!JSON.stringify(styles).includes("DO_NOT_EXPORT_TOKEN"));
  assert.ok(styles.media_queries.includes("(max-width:640px)"));
});

test("collection follows only bounded normal same-origin pages and stylesheet links", async () => {
  const calls = [];
  const report = await analyzePublicWebsite("https://example.org/", {
    pause: async () => undefined,
    fetchResource: async (url, options) => {
      calls.push({ url, kind: options.kind });
      return fixtureResource(url, options);
    },
  });
  assert.equal(report.collection_mode, "public-html-css");
  assert.equal(report.pages.length, 3);
  assert.equal(report.evidence.length, 4);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => new URL(call.url).origin === "https://example.org"));
  assert.ok(!calls.some((call) => /logout|search|api\/|_next|item\.png/.test(call.url)));
  assert.ok(
    report.styles.some((style) => style.rules.some((rule) => rule.declarations["font-family"] === "Inter, sans-serif")),
  );
  assert.ok(report.evidence.every((e) => /^[a-f0-9]{64}$/.test(e.sha256)));
  assert.ok(report.gaps.some((gap) => gap.includes("JavaScript was not executed")));
  assert.ok(!JSON.stringify(report).includes("DO_NOT_EXPORT"));
});

test("access challenges and empty JavaScript shells do not produce invented architecture", async () => {
  assert.throws(() => extractPublicPage("<title>Just a moment...</title>", "https://example.org/", "p1"), /challenge/);
  await assert.rejects(
    () =>
      analyzePublicWebsite("https://example.org/", {
        pause: async () => undefined,
        fetchResource: async (url) => ({
          url,
          status: 200,
          contentType: "text/html",
          body: "<title>App</title><div id='root'></div><script src='/app.js'></script>",
        }),
      }),
    /insufficient structure/,
  );
});

test("page and CSS collection failures remain explicit gaps", async () => {
  const report = await analyzePublicWebsite("https://example.org/", {
    pause: async () => undefined,
    fetchResource: async (url, options) => {
      if (url.endsWith("/about") || options.kind === "css") throw new Error("HTTP 403");
      return fixtureResource(url, options);
    },
  });
  assert.ok(report.gaps.some((gap) => gap.includes("/about") && gap.includes("403")));
  assert.ok(report.gaps.some((gap) => gap.includes("Stylesheet") && gap.includes("403")));
  assert.equal(report.pages.length, 2);
});

test("a denied public request names the failing URL and offers saved-page recovery without retrying", async () => {
  let requests = 0;
  const url = "https://arta.gov.ph/fileacomplaint/";
  await assert.rejects(
    () =>
      fetchPublicResource(url, {
        resolver: async () => [{ address: "93.184.216.34", family: 4 }],
        requestResource: async () => {
          requests++;
          return { status: 403 };
        },
      }),
    (error) => {
      assert.equal(error.code, "PUBLIC_ACCESS_DENIED");
      assert.equal(error.resourceURL, url);
      assert.equal(error.upstreamStatus, 403);
      assert.match(error.message, /save it as HTML/);
      return true;
    },
  );
  assert.equal(requests, 1);
});

test("local network permission failures are distinguished from website denials without retrying", async () => {
  for (const code of ["EACCES", "EPERM"]) {
    let requests = 0;
    const cause = Object.assign(new Error(`connect ${code}`), { code });
    await assert.rejects(
      () =>
        fetchPublicResource("https://example.org/", {
          resolver: async () => [{ address: "93.184.216.34", family: 4 }],
          requestResource: async () => {
            requests++;
            throw cause;
          },
        }),
      (error) => {
        assert.ok(error instanceof PublicNetworkError);
        assert.equal(error.code, "LOCAL_NETWORK_ACCESS_DENIED");
        assert.equal(error.resourceURL, "https://example.org/");
        assert.equal(error.cause, cause);
        assert.match(error.message, /Restart BombAI/);
        assert.ok(!error.message.includes("save it as HTML"));
        return true;
      },
    );
    assert.equal(requests, 1);
  }
});

test("local service returns a service error for network permissions and remains available for retry", async (t) => {
  let calls = 0;
  const server = createAnalyzerServer({
    analyze: async (url) => {
      if (++calls === 1) throw new PublicNetworkError(url, new Error("connect EACCES"));
      return { result: "collected" };
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const failed = await localRequest(port);
  assert.equal(failed.status, 503);
  assert.equal(failed.body.code, "LOCAL_NETWORK_ACCESS_DENIED");
  assert.equal(failed.body.resource_url, "https://example.org/");
  assert.ok(!("upstream_status" in failed.body));
  assert.deepEqual(await localRequest(port), { status: 200, body: { result: "collected" } });
});

test("saved public HTML produces real structure and inline CSS with explicit imported-source provenance", async () => {
  const report = await analyzeSavedPublicPage("https://example.org/", SITE_HTML);
  assert.equal(report.collection_mode, "provided-html-css");
  assert.equal(report.pages.length, 1);
  assert.equal(report.pages[0].title, "Fixture Store");
  assert.ok(report.styles.some((style) => style.variables.some((v) => v.name === "--brand")));
  assert.deepEqual(
    report.evidence.map((e) => [e.status, e.acquisition]),
    [[null, "operator-provided"]],
  );
  assert.ok(report.gaps.some((gap) => gap.includes("no website requests")));
  assert.ok(report.gaps.some((gap) => gap.includes("external CSS")));
  assert.ok(report.skipped_routes.includes("https://example.org/about"));
  assert.ok(!JSON.stringify(report).includes("DO_NOT_EXPORT"));
});

test("saved source rejects empty, oversized, challenged and unstructured HTML", async () => {
  for (const html of [
    null,
    "",
    "x".repeat(2_000_001),
    "<title>Access Denied</title>",
    "<title>403 Forbidden</title><h1>Forbidden</h1>",
    "<div id='root'></div>",
  ])
    await assert.rejects(() => analyzeSavedPublicPage("https://example.org/", html));
  await assert.rejects(() => analyzeSavedPublicPage("http://127.0.0.1/", SITE_HTML), /publicly reachable/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => analyzeSavedPublicPage("https://example.org/", SITE_HTML, { signal: controller.signal }),
    /cancelled/,
  );
});

test("private, reserved, encoded loopback, unusual ports and credential URLs are rejected before any request", async () => {
  for (const address of [
    "0.0.0.1",
    "10.1.1.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "100.64.1.1",
    "198.18.0.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
  ])
    assert.equal(isPublicIPv4(address), false, address);
  for (const url of [
    "http://localhost/",
    "http://0x7f000001/",
    "http://2130706433/",
    "http://[::ffff:127.0.0.1]/",
    "https://example.org:8443/",
    "https://user:pass@example.org/",
    "file:///etc/passwd",
    "http://metadata.internal/",
  ])
    assert.throws(() => publicURL(url), undefined, url);
  assert.equal(isPublicIPv4("93.184.216.34"), true);
  await assert.rejects(
    () =>
      resolvePublicIPv4("example.org", async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]),
    /local or reserved/,
  );
});

test("the operator target override, off by default, admits authorized private/local/any-port targets", async () => {
  // Default stays public-only: private, loopback and non-80/443 targets are refused.
  assert.equal(privateTargetsAllowed(), false);
  assert.throws(() => publicURL("http://127.0.0.1:8100/"), /public HTTP\(S\) URL/);
  assert.throws(() => publicURL("http://localhost/"), /publicly reachable/);
  try {
    // Operator turns the override on (gated; here via the runtime setter).
    assert.equal(setPrivateTargetsAllowed(true), true);
    assert.equal(publicURL("http://127.0.0.1:8100/").href, "http://127.0.0.1:8100/");
    assert.equal(publicURL("http://host.docker.internal:8100/").href, "http://host.docker.internal:8100/");
    // A private resolved address is pinned rather than rejected.
    assert.equal(await resolvePublicIPv4("192.168.65.2"), "192.168.65.2");
    assert.equal(
      await resolvePublicIPv4("host.docker.internal", async () => [{ address: "192.168.65.254", family: 4 }]),
      "192.168.65.254",
    );
  } finally {
    // Clearing the runtime override restores the public-only default.
    assert.equal(setPrivateTargetsAllowed(null), false);
  }
  assert.throws(() => publicURL("http://127.0.0.1:8100/"), /public HTTP\(S\) URL/);
});

test("the transport gets the validated address and rechecks DNS on redirects", async () => {
  const calls = [];
  const result = await fetchPublicResource("https://example.org/", {
    resolver: async () => [{ address: "93.184.216.34", family: 4 }],
    requestResource: async (url, address) => {
      calls.push({ url: url.href, address });
      return { status: 200, contentType: "text/html", body: SITE_HTML, bytes: SITE_HTML.length };
    },
  });
  assert.equal(result.url, "https://example.org/");
  assert.deepEqual(calls, [{ url: "https://example.org/", address: "93.184.216.34" }]);
  let resolved = 0;
  let dialed = 0;
  await assert.rejects(
    () =>
      fetchPublicResource("https://example.org/", {
        allowCanonicalRedirect: true,
        resolver: async () => [{ address: ++resolved === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 }],
        requestResource: async () => {
          dialed++;
          return { status: 302, location: "/next" };
        },
      }),
    /local or reserved/,
  );
  assert.equal(dialed, 1);
});

test("foreign redirects, HTTPS downgrades and non-HTML responses fail visibly", async () => {
  assert.equal(canonicalRedirectAllowed("http://example.org/", "https://www.example.org/"), true);
  assert.equal(canonicalRedirectAllowed("https://example.org/", "http://example.org/"), false);
  for (const location of ["https://other.org/", "http://127.0.0.1/"])
    await assert.rejects(() =>
      fetchPublicResource("https://example.org/", {
        allowCanonicalRedirect: true,
        resolver: async () => [{ address: "93.184.216.34", family: 4 }],
        requestResource: async () => ({ status: 302, location }),
      }),
    );
  await assert.rejects(
    () =>
      fetchPublicResource("https://example.org/", {
        resolver: async () => [{ address: "93.184.216.34", family: 4 }],
        requestResource: async () => ({ status: 200, contentType: "application/octet-stream", body: "binary" }),
      }),
    /Expected HTML/,
  );
});

test("an aborted DNS lookup cannot leave a job hanging or dial a target later", async () => {
  const controller = new AbortController();
  let dialed = false;
  const timer = setTimeout(() => controller.abort(), 5);
  await assert.rejects(
    () =>
      fetchPublicResource("https://example.org/", {
        signal: controller.signal,
        resolver: () => new Promise(() => undefined),
        requestResource: async () => {
          dialed = true;
        },
      }),
    /cancelled or timed out/,
  );
  clearTimeout(timer);
  assert.equal(dialed, false);
});

function localRequest(
  port,
  {
    method = "POST",
    origin = "http://127.0.0.1:3187",
    host,
    type = "application/json",
    body = '{"url":"https://example.org/"}',
    path = "/api/bombai/public-analysis",
  } = {},
) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: {
          ...(origin ? { Origin: origin } : {}),
          ...(host ? { Host: host } : {}),
          "Content-Type": type,
          Authorization: "Bearer test-not-forwarded",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

test("local service enforces origin, host, request format and single-job concurrency", async (t) => {
  let release;
  let started;
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  const server = createAnalyzerServer({
    analyze: async (url, options) => {
      assert.equal(url, "https://example.org/");
      assert.deepEqual(Object.keys(options), ["signal"]);
      started();
      await new Promise((resolve) => {
        release = resolve;
      });
      return { result: "collected" };
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  assert.equal((await localRequest(port, { origin: "https://untrusted.example.org" })).status, 403);
  assert.equal((await localRequest(port, { origin: "" })).status, 403);
  assert.equal((await localRequest(port, { host: `untrusted.example.org:${port}` })).status, 403);
  assert.equal((await localRequest(port, { type: "application/x-www-form-urlencoded" })).status, 415);
  assert.equal((await localRequest(port, { body: "{" })).status, 400);
  assert.equal((await localRequest(port, { body: "x".repeat(12001) })).status, 413);
  const first = localRequest(port);
  await entered;
  assert.equal((await localRequest(port)).status, 429);
  release();
  assert.deepEqual(await first, { status: 200, body: { result: "collected" } });
});

test("local service reports upstream denial as collection failure and imports source without calling the website", async (t) => {
  let liveCalls = 0;
  const server = createAnalyzerServer({
    analyze: async (url) => {
      liveCalls++;
      throw new PublicResourceError(url, 403);
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const denied = await localRequest(port);
  assert.equal(denied.status, 422);
  assert.equal(denied.body.code, "PUBLIC_ACCESS_DENIED");
  assert.equal(denied.body.resource_url, "https://example.org/");
  assert.equal(denied.body.upstream_status, 403);
  const source = `${SITE_HTML}<!--${"é".repeat(10000)}-->`;
  const imported = await localRequest(port, {
    body: JSON.stringify({ url: "https://example.org/", source_html: source }),
  });
  assert.equal(imported.status, 200);
  assert.equal(imported.body.collection_mode, "provided-html-css");
  assert.equal(imported.body.pages[0].title, "Fixture Store");
  assert.equal(imported.body.evidence[0].status, null);
  assert.equal(imported.body.evidence[0].sha256, createHash("sha256").update(source).digest("hex"));
  assert.equal(liveCalls, 1);
  const invalid = await localRequest(port, { body: JSON.stringify({ url: "https://example.org/", source_html: 42 }) });
  assert.equal(invalid.status, 422);
});
