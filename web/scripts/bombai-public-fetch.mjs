import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
])
  blocked.addSubnet(address, prefix, "ipv4");

export function isPublicIPv4(address) {
  return isIP(address) === 4 && !blocked.check(address, "ipv4");
}

// Operator-gated target override. OFF by default: the collector only reaches
// public sites on 80/443 and refuses private, loopback and reserved networks
// (SSRF protection). When the operator turns it ON — via the
// BOMBAI_ALLOW_PRIVATE_TARGETS environment variable or setPrivateTargetsAllowed()
// at runtime — the collector may also reach private/local/any-port targets the
// operator is authorized to test (e.g. their own app on host.docker.internal:8100).
// The operator is responsible for target authorization while this is on.
let runtimePrivateTargets = null;
export function setPrivateTargetsAllowed(value) {
  runtimePrivateTargets = value === null || value === undefined ? null : Boolean(value);
  return privateTargetsAllowed();
}
export function privateTargetsAllowed() {
  if (runtimePrivateTargets !== null) return runtimePrivateTargets;
  return /^(1|true|yes|on)$/i.test(String(process.env.BOMBAI_ALLOW_PRIVATE_TARGETS ?? "").trim());
}

export function publicURL(input, { allowPrivate = privateTargetsAllowed() } = {}) {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("Enter an http(s):// URL.");
  if (
    !allowPrivate &&
    (url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.port && !["80", "443"].includes(url.port)))
  )
    throw new Error("Use a public HTTP(S) URL on port 80 or 443 without credentials, a query or a fragment.");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new Error("Enter a valid URL with a host.");
  if (
    !allowPrivate &&
    (!host.includes(".") ||
      /\.(localhost|local|internal|test|invalid|example)$/.test(host) ||
      (isIP(host) && !isPublicIPv4(host)))
  )
    throw new Error(
      "Only publicly reachable website addresses are supported; local and reserved networks are blocked. Turn on the operator target override (BOMBAI_ALLOW_PRIVATE_TARGETS) to test a private or local target you are authorized to assess.",
    );
  url.hostname = host;
  return url;
}

// Only canonical www/apex changes and HTTPS upgrades are allowed at entry.
// Once canonicalized, document and stylesheet collection stays same-origin.
export function canonicalRedirectAllowed(from, to) {
  const a = new URL(from);
  const b = new URL(to);
  return (
    a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "") &&
    !(a.protocol === "https:" && b.protocol !== "https:") &&
    !b.port
  );
}

export async function resolvePublicIPv4(host, resolver = lookup, { allowPrivate = privateTargetsAllowed() } = {}) {
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolver(host, { all: true, verbatim: true });
  if (!addresses.length) throw new Error("The website did not resolve to an address.");
  if (allowPrivate) {
    // Operator override on: do not reject private/reserved addresses. The pinned
    // IPv4 is still used for the connection (no fallback to an unvalidated result).
    const anyV4 = addresses.find((item) => isIP(item.address) === 4);
    if (!anyV4) throw new Error("The collector currently requires an IPv4 address.");
    return anyV4.address;
  }
  if (addresses.some((item) => item.family === 4 && !isPublicIPv4(item.address)))
    throw new Error("The website resolves to a local or reserved address.");
  // IPv6 is deliberately not dialed in this initial collector. No fallback to
  // an unvalidated DNS result, mapped address, ambient proxy or cached socket.
  const address = addresses.find((item) => isPublicIPv4(item.address));
  if (!address) throw new Error("The public collector currently requires a public IPv4 address.");
  return address.address;
}

export class PublicResourceError extends Error {
  constructor(url, status) {
    const denied = status === 401 || status === 403;
    super(
      denied
        ? `The website denied BombAI's public request (HTTP ${status}) at ${url}. If this public page opens normally in your browser, save it as HTML and choose "Use a saved public page". Otherwise choose a publicly accessible page or request access from the site operator.`
        : `Public resource returned HTTP ${status} at ${url}.`,
    );
    this.name = "PublicResourceError";
    this.code = denied ? "PUBLIC_ACCESS_DENIED" : "PUBLIC_HTTP_ERROR";
    this.resourceURL = url;
    this.upstreamStatus = status;
  }
}

export class PublicNetworkError extends Error {
  constructor(url, cause) {
    super(
      "BombAI's local collector does not have permission to connect to the internet. Restart BombAI from a terminal with network access, or grant network access and restart the collector. The website did not return an HTTP denial.",
      { cause },
    );
    this.name = "PublicNetworkError";
    this.code = "LOCAL_NETWORK_ACCESS_DENIED";
    this.resourceURL = url;
  }
}

export async function fetchPublicResource(
  input,
  {
    kind = "html",
    origin,
    allowCanonicalRedirect = false,
    signal,
    resolver = lookup,
    requestResource = requestPinned,
    allowPrivate = privateTargetsAllowed(),
  } = {},
) {
  let current = publicURL(input, { allowPrivate });
  const initial = current.href;
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (signal?.aborted) throw new Error("Public analysis was cancelled or exceeded its time limit.");
    if (origin && current.origin !== origin)
      throw new Error("A linked resource redirected outside the observed origin.");
    const lookupSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(new Error("Public DNS lookup was cancelled or timed out."));
      lookupSignal.addEventListener("abort", onAbort, { once: true });
    });
    let address;
    try {
      address = await Promise.race([resolvePublicIPv4(current.hostname, resolver, { allowPrivate }), aborted]);
    } finally {
      lookupSignal.removeEventListener("abort", onAbort);
    }
    let result;
    try {
      result = await requestResource(current, address, { kind, signal });
    } catch (error) {
      if (["EACCES", "EPERM"].includes(error?.code)) throw new PublicNetworkError(current.href, error);
      throw error;
    }
    if ([301, 302, 303, 307, 308].includes(result.status)) {
      if (!result.location) throw new Error("The website returned a redirect without a location.");
      const next = publicURL(new URL(result.location, current).href, { allowPrivate });
      const allowed = origin
        ? next.origin === origin
        : allowCanonicalRedirect && canonicalRedirectAllowed(initial, next.href);
      if (!allowed) throw new Error("The website redirects to another site. Enter its final public URL explicitly.");
      current = next;
      continue;
    }
    if (result.status < 200 || result.status >= 300) throw new PublicResourceError(current.href, result.status);
    const expected = kind === "css" ? /text\/css/i : /(?:text\/html|application\/xhtml\+xml)/i;
    if (!expected.test(result.contentType))
      throw new Error(`Expected ${kind === "css" ? "CSS" : "HTML"} but the resource has another content type.`);
    return {
      url: current.href,
      status: result.status,
      contentType: result.contentType,
      body: result.body,
      bytes: result.bytes,
    };
  }
  throw new Error("Too many website redirects.");
}

function requestPinned(url, address, { kind, signal }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let response;
    let decoder;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (error) {
        response?.destroy();
        decoder?.destroy();
        req.destroy();
        reject(error);
      } else resolve(result);
    };
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "GET",
        agent: false,
        family: 4,
        autoSelectFamily: false,
        signal,
        lookup: (_host, options, callback) =>
          options?.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4),
        headers: {
          "User-Agent": "BombAI-PublicArchitecture/1.0",
          Accept: kind === "css" ? "text/css" : "text/html,application/xhtml+xml",
          "Accept-Encoding": "gzip, deflate, br",
        },
      },
      (res) => {
        response = res;
        const status = res.statusCode ?? 0;
        if (status >= 300) {
          res.destroy();
          finish(null, { status, location: res.headers.location, body: "", bytes: 0, contentType: "" });
          return;
        }
        const contentType = String(res.headers["content-type"] ?? "");
        const encoding = String(res.headers["content-encoding"] ?? "identity").toLowerCase();
        if (!["identity", "gzip", "deflate", "br"].includes(encoding)) {
          finish(new Error("Unsupported response compression."));
          return;
        }
        let encodedBytes = 0;
        res.on("data", (chunk) => {
          encodedBytes += chunk.length;
          if (encodedBytes > 2_000_000) finish(new Error("Public resource exceeded the 2 MB transfer limit."));
        });
        decoder =
          encoding === "gzip"
            ? createGunzip()
            : encoding === "deflate"
              ? createInflate()
              : encoding === "br"
                ? createBrotliDecompress()
                : null;
        const stream = decoder ? res.pipe(decoder) : res;
        const chunks = [];
        let bytes = 0;
        res.on("error", (error) => finish(error));
        stream.on("error", (error) => finish(error));
        stream.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 2_000_000) finish(new Error("Decoded public resource exceeded the 2 MB limit."));
          else chunks.push(chunk);
        });
        stream.on("end", () =>
          finish(null, { status, contentType, bytes, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    const deadline = setTimeout(() => finish(new Error("Public resource timed out after 12 seconds.")), 12000);
    req.on("error", (error) => finish(error));
    req.end();
  });
}
