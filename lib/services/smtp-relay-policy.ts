import { isIP } from "node:net";
import { prisma } from "@/lib/db/prisma";
import { resolvePublicAddress } from "@/lib/services/public-host";

/** Where to connect, and the name its certificate must carry when that is an
 *  address standing for a name. */
export type SmtpEndpoint = { host: string; servername?: string };

/**
 * Where a user's alert email goes when they name an SMTP host of their own, or
 * null when they may not use it.
 *
 * The optional `mail` service relays for anything on the Docker network with
 * no credentials (docker-mailserver's SMTP_ONLY mode has no SASL, see
 * dev-docs/alerts.md), and signs what it sends with the instance's domain.
 * With every user choosing their own SMTP host, a member pointing theirs at
 * it could send mail under that domain to anyone, saying anything (an alert
 * rule's message is free text), or reach any other service on that network.
 * So the instance's own network - the `mail` service, or any private address -
 * is the admin's. A member reaches it only through the server the admin set up
 * for the instance (lib/services/instance-mail.ts), whose host they never
 * choose; a host of their own must be a public one (Gmail, Outlook...).
 *
 * A name that does not resolve is refused for a member too: nothing could be
 * sent there anyway, and a check that fails open is not one. The address
 * checked is the one returned, so the name is not resolved a second time.
 */
export async function smtpEndpointFor(userId: string, host: string): Promise<SmtpEndpoint | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!user) return null;
  if (user.role === "ADMIN") return { host };
  const address = await resolvePublicAddress(host);
  if (!address) return null;
  return isIP(host) ? { host: address } : { host: address, servername: host };
}
