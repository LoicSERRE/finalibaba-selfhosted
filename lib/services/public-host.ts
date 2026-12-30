import { lookup } from "node:dns";
import { lookup as lookupAsync } from "node:dns/promises";
import { Agent } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isLocalHostname, isPrivateAddress } from "@/lib/domain/network-address";

/**
 * Connecting to a host a user typed, without letting it be the instance's own
 * network.
 *
 * Checking a name and then handing that name to the client resolves it twice,
 * and a DNS server can answer something else the second time. So the address
 * checked is the address used: resolvePublicAddress returns it, and
 * publicHttpsAgent does the check inside the connection's own lookup.
 */

/** The address to connect to, or null when the host is not a public one. Any
 *  private address among the answers refuses the name, and so does no answer. */
export async function resolvePublicAddress(host: string): Promise<string | null> {
  if (isLocalHostname(host)) return null;
  if (isIP(host)) return isPrivateAddress(host) ? null : host;
  try {
    const addresses = await lookupAsync(host, { all: true });
    if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) return null;
    // IPv4 first: a Docker network often has no IPv6 route.
    return (addresses.find((a) => a.family === 4) ?? addresses[0]).address;
  } catch {
    return null;
  }
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
      return callback(new Error("Refused: not a public address"), "", 0);
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
};

/** An HTTPS agent that only connects to the public internet. */
export const publicHttpsAgent = new Agent({ lookup: publicLookup });

/** Whether a URL can be a push service's: https, on a public host. A name is
 *  checked again when connecting (publicHttpsAgent); an address is not looked
 *  up then, so this is where it is refused. */
export function isPublicHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return url.protocol === "https:" && !isLocalHostname(host) && !isPrivateAddress(host);
}
