import { beforeEach, describe, expect, it, vi } from "vitest";
import { isLocalHostname, isPrivateAddress } from "@/lib/domain/network-address";
import { isPublicHttpsUrl, publicHttpsAgent } from "@/lib/services/public-host";

// The instance's own mail relay signs with its domain and asks for no
// credentials: only the admin's alerts may go through it, or through anything
// else on the instance's network.

const h = vi.hoisted(() => ({ role: "MEMBER" as "ADMIN" | "MEMBER" | null, dns: new Map<string, string[]>() }));

vi.mock("@/lib/db/prisma", () => ({
  prisma: { user: { findUnique: async () => (h.role ? { role: h.role } : null) } },
}));
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => {
    const addresses = h.dns.get(host);
    if (!addresses) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  },
}));

const { smtpEndpointFor } = await import("@/lib/services/smtp-relay-policy");

beforeEach(() => {
  h.role = "MEMBER";
  h.dns = new Map([
    ["smtp.gmail.com", ["142.250.102.108", "2a00:1450:4013:c00::6c"]],
    ["mail.instance.example", ["172.18.0.5"]],
    ["mixed.example", ["93.184.216.34", "10.0.0.7"]],
  ]);
});

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "::1", "::", "fd12:3456::1", "fc00::1", "fe80::1", "fe80::1%eth0", "::ffff:192.168.1.1",
    // The same mapped addresses in their other spellings.
    "::ffff:ac12:2", "0:0:0:0:0:ffff:172.18.0.2", "0:0:0:0:0:ffff:7f00:1", "224.0.0.1", "255.255.255.255",
  ])("%s is private", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "172.32.0.1", "172.15.0.1", "100.128.0.1", "2a00:1450::1", "::ffff:8.8.8.8", "::ffff:808:808", "mail"])(
    "%s is not",
    (ip) => expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("isLocalHostname", () => {
  it.each(["mail", "MAIL", "sync", "localhost", "foo.localhost", "mail."])("%s is local", (host) =>
    expect(isLocalHostname(host)).toBe(true),
  );
  it.each(["smtp.gmail.com", "mail.instance.example", "8.8.8.8"])("%s is not", (host) =>
    expect(isLocalHostname(host)).toBe(false),
  );
});

describe("smtpEndpointFor", () => {
  it("lets the admin use the instance's own relay", async () => {
    h.role = "ADMIN";
    await expect(smtpEndpointFor("owner", "mail")).resolves.toEqual({ host: "mail" });
    await expect(smtpEndpointFor("owner", "10.0.0.2")).resolves.toEqual({ host: "10.0.0.2" });
  });

  // The address checked is the address used: naming the host again would have
  // it resolved a second time, possibly to something else.
  it("connects a member to the address it checked, under the provider's name", async () => {
    await expect(smtpEndpointFor("member", "smtp.gmail.com")).resolves.toEqual({
      host: "142.250.102.108",
      servername: "smtp.gmail.com",
    });
    await expect(smtpEndpointFor("member", "8.8.8.8")).resolves.toEqual({ host: "8.8.8.8" });
  });

  it.each([
    ["the mail service by name", "mail"],
    ["loopback", "127.0.0.1"],
    ["a private address written as IPv6", "::ffff:ac12:5"],
    ["a private address", "172.18.0.5"],
    ["a public name resolving inside", "mail.instance.example"],
    ["a name with one private address among public ones", "mixed.example"],
    ["a name that does not resolve", "nowhere.invalid"],
  ])("refuses a member %s", async (_label, host) => {
    await expect(smtpEndpointFor("member", host)).resolves.toBeNull();
  });

  it("refuses a user who does not exist", async () => {
    h.role = null;
    await expect(smtpEndpointFor("ghost", "smtp.gmail.com")).resolves.toBeNull();
  });
});

describe("isPublicHttpsUrl", () => {
  it.each(["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x"])(
    "accepts the push service %s",
    (url) => expect(isPublicHttpsUrl(url)).toBe(true),
  );
  it.each([
    `${"http"}://fcm.googleapis.com/x`, "https://sync:8000/x", "https://localhost/x", "https://127.0.0.1/x",
    "https://172.18.0.3/x", "https://[::1]/x", "https://[::ffff:172.18.0.3]/x", "https://2130706433/x", "ftp://a.example", "x", null, { not: "x" },
  ])("refuses %s", (url) => expect(isPublicHttpsUrl(url)).toBe(false));
});

describe("publicHttpsAgent", () => {
  type Lookup = (host: string, options: object, done: (error: Error | null) => void) => void;
  const { lookup } = publicHttpsAgent.options as { lookup: Lookup };

  // "localhost" resolves to loopback on any machine, without a network.
  it.each([{}, { all: true }])("refuses a name that resolves inside, with %o", async (options) => {
    const error = await new Promise<Error | null>((resolve) => lookup("localhost", options, resolve));
    expect(error?.message).toMatch(/not a public address/);
  });
});
