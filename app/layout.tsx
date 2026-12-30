import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { SidebarWrapper } from "@/components/layout/sidebar-wrapper";
import { AutoSync } from "@/components/layout/auto-sync";
import { ServiceWorkerRegistration } from "@/components/layout/service-worker-registration";
import { MainContent } from "@/components/layout/main-content";
import { SessionEnded } from "@/components/auth/session-ended";
import { AppLockGate } from "@/components/layout/app-lock-gate";
import { TwoFactorRequired } from "@/components/auth/two-factor-required";
import { requiresTwoFactor } from "@/lib/services/two-factor-policy";
import { RealtimeRefresh } from "@/components/layout/realtime-refresh";
import { prisma } from "@/lib/db/prisma";
import { getPublicViewer, isEndedSession, isRevokedSession, isDemoMode } from "@/lib/auth-context";
import { resolveThemePreference } from "@/lib/domain/theme";
import { DISCRETION_COOKIE, isDiscreet } from "@/lib/domain/discretion";
import { BASE_CURRENCY_ATTRIBUTE, baseCurrency } from "@/lib/utils/base-currency";
import { DiscretionScrambler, DiscretionShortcut } from "@/components/layout/discretion";
import { DiscretionShake } from "@/components/layout/discretion-shake";
import { Toaster } from "@/components/ui/toast";
import { CommandPalette } from "@/components/layout/command-palette";
import { isBareRoute } from "@/lib/domain/bare-routes";
import "./globals.css";

const ibmPlexSans = IBM_Plex_Sans({
  variable: "--font-ibm-plex-sans",
  subsets: ["latin"],
  // 300 was loaded and preloaded but never used - grep finds no font-light
  // anywhere - so every page paid for a font file it would never draw with,
  // and the browser warned about it ("preloaded but not used within a few
  // seconds from the window's load event").
  weight: ["400", "500", "600", "700"],
});

const ibmPlexMono = IBM_Plex_Mono({
  variable: "--font-ibm-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
  // Used by a handful of components (a code input, a couple of tabular
  // figures), so most pages never draw with it. Preloading it there is the
  // same wasted request, and the same warning. It still loads normally on the
  // pages that do use it.
  preload: false,
});

export const metadata: Metadata = {
  title: "Finalibaba",
  description: "Your wealth, at a glance",
  // No `manifest:` entry: the tag is rendered by hand in <head> below so it
  // can carry crossOrigin. See app/site.webmanifest/route.ts.
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Finalibaba",
  },
};

// Static width/initialScale/themeColor + dynamic colorScheme (from the
// THEME cookie - see lib/actions/theme.ts) can't be split across a static
// `viewport` export and a `generateViewport()` one; Next only allows one or
// the other per segment. The whole root layout already reads cookies() for
// locale (i18n/request.ts) and is fully dynamic per request regardless
// (see CLAUDE.md's route table - almost nothing in this app is `○` static),
// so making viewport async here doesn't introduce a new blocking cost.
export async function generateViewport(): Promise<Viewport> {
  const theme = resolveThemePreference((await cookies()).get("THEME")?.value);
  return {
    width: "device-width",
    initialScale: 1,
    themeColor: "#6366f1",
    // "light dark" (not a single fixed value) tells the browser it can
    // pick either at its own discretion for native UI (scrollbars, form
    // controls) - the only way those follow an OS theme change live too,
    // not just this app's own CSS tokens (globals.css's own
    // @media(prefers-color-scheme) block).
    colorScheme: theme === "auto" ? "light dark" : theme,
  };
}

type LayoutViewer = {
  viewer: Awaited<ReturnType<typeof getPublicViewer>>;
  sessionEnded: boolean;
  endedReason: "deleted" | "revoked";
};

async function layoutViewer(): Promise<LayoutViewer> {
  try {
    return { viewer: await getPublicViewer(), sessionEnded: false, endedReason: "deleted" };
  } catch (e) {
    // Deleted OR revoked: both mean this browser must be signed out, but the
    // two say very different things to the person reading the screen.
    if (!isEndedSession(e)) throw e;
    return { viewer: null, sessionEnded: true, endedReason: isRevokedSession(e) ? "revoked" : "deleted" };
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  const messages = await getMessages();
  const cookieStore = await cookies();
  const theme = resolveThemePreference(cookieStore.get("THEME")?.value);
  // Rendered server-side so the figures are blurred from the first paint,
  // never flashed until hydration - see lib/domain/discretion.ts.
  const discreet = isDiscreet(cookieStore.get(DISCRETION_COOKIE)?.value);
  // Skipped entirely in demo mode - no real device-pairing story for a
  // public demo, and this would just be an extra query on every page load
  // for a feature that can never actually be enabled there anyway (see
  // app/settings/page.tsx's own AppLockSection gate).
  // Per-user as of v2.0 (app-lock moved from the settings singleton to the
  // User row). getViewer() resolves to the instance owner in mono mode, so
  // this behaves exactly as before when AUTH_ENABLED is off.
  //
  // The viewer id is also what namespaces the service worker's runtime cache
  // and the app-lock's own sessionStorage key - both are per-browser stores
  // that would otherwise be shared between two accounts using the same
  // browser. See ServiceWorkerRegistration and AppLockGate.
  //
  // A deleted account is the one thing this cannot resolve: the session cookie
  // stays valid for its full 30 days, so the browser keeps sending it. The
  // page is replaced by SessionEnded, which signs the browser out - rendering
  // children here would run a page for an account that no longer exists.
  //
  // getPublicViewer, not getViewer: this layout also renders the public routes
  // (/login, /invite/*, /shared/*), where nobody is signed in. A null viewer
  // there draws a bare shell and nothing that reads user data; anywhere else it
  // goes to /login. It never resolves to the owner.
  const { viewer, sessionEnded, endedReason } = await layoutViewer();

  const pathname = (await headers()).get("x-pathname") ?? "";
  // The middleware sends anonymous requests for private routes to /login
  // before they get here; this is the backstop if it ever does not.
  if (!viewer && !sessionEnded && !isBareRoute(pathname)) redirect("/login");

  const account =
    isDemoMode() || !viewer
      ? null
      : await prisma.user.findUnique({
          where: { id: viewer.id },
          select: { appLockEnabled: true, totpEnabled: true },
        });
  // Never applied on a public route. Before getPublicViewer existed, /login,
  // /invite and /shared resolved to the instance owner, and handing an
  // anonymous browser the OWNER's app-lock flag is what let a freshly
  // signed-in member inherit a lock screen that belonged to somebody else
  // (see AppLockGate). Anonymous visitors now get no viewer at all; the guard
  // stays for a signed-in user opening a share link.
  const appLockEnabled = isBareRoute(pathname) ? false : (account?.appLockEnabled ?? false);

  // The instance policy, checked here so no page is rendered for a user who
  // must enrol first; getViewer refuses the same user in every Server Action
  // and API route (lib/auth-context.ts). Never applies in mono mode, where
  // there is no login for a second factor to sit behind.
  // No route is exempt, /settings included: it used to be, as the place the
  // setup lived, and it also showed the user's API keys and share links - a
  // password alone was enough to copy one. The setup now sits in the gate.
  const mustSetUpTotp =
    !!viewer &&
    !viewer.isMonoMode &&
    !account?.totpEnabled &&
    (await requiresTwoFactor());

  return (
    <html
      lang={locale}
      // "auto" renders no attribute at all, letting globals.css's
      // @media(prefers-color-scheme) block decide live - "dark" renders an
      // explicit attribute too, even though it duplicates the bare :root
      // default's own values, specifically so that block's
      // :not([data-theme]) condition excludes it (an explicit "Sombre"
      // choice must never get silently overridden by a light-preferring
      // OS). See globals.css's "Light theme"/"Auto theme" comments for the
      // full reasoning.
      {...(theme === "auto" ? {} : { "data-theme": theme })}
      {...(discreet ? { "data-discreet": "" } : {})}
      // What formatCurrency reads in the browser - the same value the server
      // formats with, so hydration agrees (lib/utils/base-currency.ts).
      {...{ [BASE_CURRENCY_ATTRIBUTE]: baseCurrency() }}
      className={`${ibmPlexSans.variable} ${ibmPlexMono.variable} antialiased h-full`}
    >
      <head>
        {/* crossOrigin is the whole point of hand-rolling this tag: a manifest
            is fetched WITHOUT credentials by default, so behind an
            authenticating reverse proxy (Cloudflare Access, Authelia,
            oauth2-proxy - all of which this project's README recommends) the
            request arrives with no session cookie and gets redirected to the
            proxy's own login host. The browser then refuses that cross-origin
            manifest under `default-src 'self'`, which is what a user saw:
            "Loading a manifest from ... violates the following Content
            Security Policy directive". "use-credentials" sends the cookie, the
            proxy lets it through, and it stays same-origin.

            Next's metadata.manifest only takes a URL and its file convention
            auto-links a tag we cannot influence, which is why the manifest is
            a plain Route Handler now - see that file. */}
        <link rel="manifest" href="/site.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body className="flex min-h-full bg-[var(--background)]">
        <NextIntlClientProvider messages={messages}>
          <DiscretionShortcut />
          <DiscretionScrambler />
          <DiscretionShake />
          <Toaster />
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 z-[100] px-4 py-2 bg-[var(--accent-strong)] text-white rounded-lg text-sm font-medium"
          >
            Skip to content
          </a>
          {viewer && mustSetUpTotp ? (
            <TwoFactorRequired />
          ) : viewer ? (
            <>
              <AppLockGate enabled={appLockEnabled} userId={viewer.id}>
                <SidebarWrapper />
                <MainContent>{children}</MainContent>
              </AppLockGate>
              {!isDemoMode() && <AutoSync />}
              <ServiceWorkerRegistration offlinePages={process.env.AUTH_ENABLED !== "true"} userId={viewer.id} />
              <RealtimeRefresh />
              <CommandPalette />
            </>
          ) : sessionEnded ? (
            <SessionEnded reason={endedReason} />
          ) : (
            // Anonymous visitor on a public route: the page alone. No sidebar,
            // no auto-sync, no realtime stream, no service worker - every one
            // of those acts on behalf of a user, and there is none.
            <MainContent>{children}</MainContent>
          )}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
