import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent } from "undici";

export class SsrfBlockedError extends Error {}
/** The hostname could not be resolved; a transient DNS failure, not a block. */
export class DnsResolutionError extends Error {}

const pinnedAgents = new Map<string, InstanceType<typeof Agent>>();

/**
 * Fetch pinned to the vetted addresses, so DNS cannot rebind between the check
 * and the connect. Both the global-fetch fallback and ICS sync use this.
 */
export function fetchPinned(
  url: string,
  init: RequestInit,
  addresses: string[],
): Promise<Response> {
  const hostname = new URL(url).hostname;
  let agent = pinnedAgents.get(hostname);
  if (!agent) {
    agent = new Agent({
      connect: {
        lookup: (_hostname, options, callback) => {
          if (options.all) {
            callback(
              null,
              addresses.map((address) => ({ address, family: isIP(address) || 4 })),
            );
          } else {
            const first = addresses[0] ?? "";
            callback(null, first, isIP(first) || 4);
          }
        },
      },
    });
    pinnedAgents.set(hostname, agent);
  }
  // the dispatcher option is undici's, the DOM RequestInit type does not know it
  return globalThis.fetch(url, { ...init, dispatcher: agent } as RequestInit);
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.has(status);
}

/** Non-global IPv4 ranges: loopback, private, link-local, CGNAT, documentation, multicast, reserved. */
function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function expandIPv6(ip: string): number[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const groups: number[] = [];
    for (const part of side.split(":")) {
      if (part.includes(".")) {
        const octets = part.split(".").map(Number);
        if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
          return null;
        }
        groups.push(
          ((octets[0] ?? 0) << 8) | (octets[1] ?? 0),
          ((octets[2] ?? 0) << 8) | (octets[3] ?? 0),
        );
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
        groups.push(Number.parseInt(part, 16));
      }
    }
    return groups;
  };
  const left = parseSide(halves[0] ?? "");
  const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];
  if (left === null || right === null) return null;
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;
  return [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}

function isPrivateIPv6(ip: string): boolean {
  const groups = expandIPv6(ip);
  if (!groups) return true;
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true; // ::1
  const first = groups[0] ?? 0;
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if (first >= 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if ((first & 0xffc0) === 0x100) return true; // 100::/64 discard
  // 6to4 (2002::/16) embeds the IPv4 in groups 1-2, NAT64 (64:ff9b::/96) in groups 6-7
  if (first === 0x2002) {
    const a = (groups[1] ?? 0) >> 8;
    const b = (groups[1] ?? 0) & 0xff;
    const c = (groups[2] ?? 0) >> 8;
    const d = (groups[2] ?? 0) & 0xff;
    return isPrivateIPv4(`${a}.${b}.${c}.${d}`);
  }
  if (first === 0x0064 && groups[1] === 0xff9b) {
    const a = (groups[6] ?? 0) >> 8;
    const b = (groups[6] ?? 0) & 0xff;
    const c = (groups[7] ?? 0) >> 8;
    const d = (groups[7] ?? 0) & 0xff;
    return isPrivateIPv4(`${a}.${b}.${c}.${d}`);
  }
  // IPv4-mapped ::ffff:a.b.c.d
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const a = (groups[6] ?? 0) >> 8;
    const b = (groups[6] ?? 0) & 0xff;
    const c = (groups[7] ?? 0) >> 8;
    const d = (groups[7] ?? 0) & 0xff;
    return isPrivateIPv4(`${a}.${b}.${c}.${d}`);
  }
  return false;
}

export function isPrivateIpAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPrivateIPv4(ip);
  if (family === 6) return isPrivateIPv6(ip);
  return true;
}

export interface PublicUrl {
  url: URL;
  /** Every address the host resolved to, vetted. Pin transports to these. */
  addresses: string[];
}

/** Parse and vet a URL: http/https only, and every resolved address must be public. */
export async function resolvePublicUrl(raw: string): Promise<PublicUrl> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfBlockedError(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfBlockedError(`Only http/https URLs supported, got ${url.protocol}`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new SsrfBlockedError(`Access to internal addresses is not allowed: ${hostname}`);
  }
  if (isIP(hostname)) {
    if (isPrivateIpAddress(hostname)) {
      throw new SsrfBlockedError(`Access to internal addresses is not allowed: ${hostname}`);
    }
    return { url, addresses: [hostname] };
  }
  let addresses: string[];
  try {
    const results = await lookup(hostname, { all: true, verbatim: true });
    addresses = results.map((result) => result.address);
  } catch {
    throw new DnsResolutionError(`Could not resolve host: ${hostname}`);
  }
  if (addresses.length === 0 || addresses.some((address) => isPrivateIpAddress(address))) {
    throw new SsrfBlockedError(`Access to internal addresses is not allowed: ${hostname}`);
  }
  return { url, addresses };
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  return (await resolvePublicUrl(raw)).url;
}
