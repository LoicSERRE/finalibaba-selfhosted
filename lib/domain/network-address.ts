import { BlockList, isIP } from "node:net";

// Everything that is not the public internet. IPv4: "this network", private,
// carrier-grade NAT, loopback, link-local (cloud metadata), benchmarking,
// multicast, reserved. IPv6: unspecified and loopback, local NAT64, unique
// local, link-local, the old site-local, multicast. An IPv4 range also matches
// the same address mapped into IPv6 (::ffff:10.0.0.1), however it is written:
// BlockList compares addresses, not their spelling.
const NOT_PUBLIC_V4 =
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4";
const NOT_PUBLIC_V6 = "::/127 64:ff9b:1::/48 fc00::/7 fe80::/10 fec0::/10 ff00::/8";

const notPublic = new BlockList();
function block(ranges: string, family: "ipv4" | "ipv6") {
  for (const range of ranges.split(" ")) {
    const [network, prefix] = range.split("/");
    notPublic.addSubnet(network, Number(prefix), family);
  }
}
block(NOT_PUBLIC_V4, "ipv4");
block(NOT_PUBLIC_V6, "ipv6");

/**
 * Whether an address is this machine's or its private network's rather than
 * the internet's. Not an IP at all is not "private" - resolve it first.
 */
export function isPrivateAddress(ip: string): boolean {
  const address = ip.split("%", 1)[0]; // fe80::1%eth0
  const version = isIP(address);
  if (version === 0) return false;
  return notPublic.check(address, version === 4 ? "ipv4" : "ipv6");
}

/** A name with no dot - `mail`, `sync`, `localhost` - is a local one: a
 *  Docker service or the machine itself, never a public mail provider. */
export function isLocalHostname(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/\.$/, "");
  return name === "localhost" || name.endsWith(".localhost") || (isIP(name) === 0 && !name.includes("."));
}
