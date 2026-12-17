# Finalibaba - Self-Hosted

> Self-hosted personal wealth dashboard. Track net worth, investments, real estate, loans, and crypto in one place.
> Free, source-available alternative to Finary, with per-account tax treatment (French PEA/CTO defaults, or Exempt/Deferred/custom rate for ISA, Roth IRA, 401k, and other non-French wrappers).

[![License: PolyForm Noncommercial](https://img.shields.io/badge/License-PolyForm%20Noncommercial-blue.svg)](LICENSE.md)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)](https://nextjs.org)
[![Finalibaba on StartupScores](https://startupscores.com/badge/finalibaba.svg?style=shield&v=combo&theme=dark)](https://startupscores.com/open-source/finalibaba)

---

## Features

- **Net worth dashboard** - gross and net of latent taxes, monthly trend, allocation breakdown
- **All asset types** - bank accounts, investments (PEA / CTO / Crypto), real estate, automobiles, loans
- **Per-account tax treatment** - each investment/crypto account is Taxable (its own rate), Exempt (ISA, Roth IRA), or Deferred (PER, 401k) - not limited to the French PEA/CTO model
- **Budgets & categories** - categorize transactions, set monthly budget envelopes, bulk-categorize recurring spend
- **Recurring transactions** - auto-detected subscriptions and regular income, 90-day cash-flow projection, missed-payment alerts
- **Income tracking** - record dividends and interest received as real events, separate from balance snapshots
- **Multi-currency** - hold positions in USD, GBP, or CHF, converted to EUR automatically
- **Analytics** - savings rate, survival runway, sector exposure, passive income, time-weighted return and XIRR, benchmark comparison with the same deposits (MSCI World / S&P 500 / CAC 40), portfolio rebalancing suggestions
- **Annual tax report** - realized gains, dividend income, and taxable events for the year, exportable
- **CSV import & backup/restore** - bulk-import transactions/balance history for accounts without auto-sync; one-command database export and restore
- **Automatic sync** (optional) - Trade Republic (18 EU countries, positions + full transaction history with real labels) · French and European banks via Woob · GoCardless PSD2 (2,200+ EU/UK banks, *for existing GoCardless credentials only - they closed new signups in July 2025*)
- **Public REST API** (optional) - read-only, revocable API keys for net worth, accounts, and recent transactions - build a Home Assistant sensor or a custom dashboard widget without sharing your app password
- **Read-only share links** - a token-gated `/shared/<token>` URL for an accountant or family member, with holdings and recent transactions as opt-in extras - no app password needed, works independently of built-in auth
- **Installable, works offline** - add it to your home screen on mobile or desktop; pages you've already visited stay viewable without a connection (when built-in auth is off - see the PWA section below for why)
- **Dark or light theme** - switchable in Settings, dark by default
- **English & French UI** - language auto-detected from browser, switchable in Settings
- **Multi-user** (optional) - invite others to the same instance, each with their own isolated portfolio; share a whole portfolio read-only, or co-own individual accounts. Off unless you turn authentication on - a single-user instance behaves exactly as it always has
- **100% self-hosted** - your data stays on your server

## Tech stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 · React 19 · TypeScript |
| Styling | Tailwind CSS v4 |
| Database | PostgreSQL 16 · Prisma ORM |
| Auto-sync | Python · FastAPI · pytr · Woob |
| Charts | Recharts |
| Deployment | Docker · Docker Compose |

---

## Quick start

**Prerequisites:** Docker and Docker Compose.

```bash
git clone https://github.com/LoicSERRE/finalibaba-selfhosted
cd finalibaba-selfhosted
cp .env.example .env
```

Edit `.env` - at minimum set:

```env
POSTGRES_PASSWORD=        # strong random password
NEXTAUTH_SECRET=          # openssl rand -base64 32
```

```bash
docker compose up -d
docker compose exec app pnpm exec prisma db seed  # optional - pre-populates common banks
```

Open [http://localhost:3000](http://localhost:3000). First boot takes a few minutes while the image builds.

**Not in euros?** Set `BASE_CURRENCY` in `.env` **before the first start** - `EUR` (default), `USD`, `GBP` or `CHF`. Every amount is kept and shown in it; accounts and positions in other currencies are converted at each day's rate. It is settled at the first boot and changing it later does not convert existing figures, so pick it once.

---

## Account types

All types can be added and updated manually from the UI. Auto-sync is optional.

| Type | Description | Auto-sync |
|---|---|---|
| Checking / Savings | Bank accounts with balance history | Woob (FR banks) · Trade Republic (cash account) |
| Investment - PEA / CTO | Stock and ETF portfolios with live prices | Trade Republic |
| Crypto | Cryptocurrency wallets with live prices | Trade Republic |
| Real estate | Property with optional mortgage liability | - |
| Automobile | Vehicle with purchase price | - |
| Loan | Amortising loan with auto-computed remaining capital | - |
| Meal vouchers | Ticket Restaurant and similar | - |

---

## Automatic sync (optional)

All sync modules are **optional** - the app works fully without them. Leave credentials blank to disable a module.

### Trade Republic

Available in 18 EU countries: AT, BE, DE, EE, ES, FI, FR, GR, IE, IT, LT, LU, LV, NL, PL, PT, SI, SK.

**From the interface (recommended).** In **Settings → Institutions**, click **Add an institution**, search for **Trade Republic** in the bank list, and enter your phone number and PIN. Then **Connect** on that institution's row and approve the login in the Trade Republic app (or type your authenticator code, if you use one). Nothing to put in `.env`, no terminal, and every user on a multi-user instance can connect their own account this way - see [Multiple users](#multiple-users-optional).

**From `.env` (the original path, still supported).** Set `TR_PHONE` and `TR_PIN`, then run the interactive setup once:

```bash
docker compose exec -it sync python setup_tr.py
# Approve the login in the TR app (or type your authenticator code)
```

Either way the session persists in a Docker volume. Trade Republic ends a web session about a day after it starts, so expect to approve a new login in the app roughly daily - from Settings for a UI-configured account, or by re-running the command above for the `.env` one.

> [!IMPORTANT]
> **One Trade Republic account can only be connected once per instance.** Trade Republic allows a single active web session per account, so putting the same phone number in `.env` *and* on an institution makes the two log each other out on every sync. Pick one path.

#### Moving an existing `.env` connection into the interface

Your accounts and their whole history are kept - nothing is deleted, the accounts are simply handed over to the new credentials.

1. **Settings → Institutions → Configure sync** on your Trade Republic institution, and enter your phone number and PIN.
2. **Remove `TR_PHONE` and `TR_PIN` from `.env`** and restart (`docker compose up -d`). Do this before the next step: while they are set, the `.env` sync would recreate the old accounts right after you moved them.
3. Reopen the same dialog and click **Take over existing accounts**.
4. Click **Connect** on that institution and enter the code from the Trade Republic app, then sync.

The button refuses to run while `TR_PHONE` is still set, so the order is enforced rather than left to you to remember.

**If you already ended up with two of every account** (8 instead of 4, because a sync ran before step 2), run `./scripts/fix-duplicate-tr-accounts.sh` on the server. It shows both copies of each account side by side with how far their history actually reaches, then `--apply` merges everything the second copy holds and the first does not onto the one being kept, deletes the redundant copy, and hands the survivor to the new credentials. Nothing is thrown away. Dry-run by default.

Syncs positions, cash balance, **and** the cash account's full transaction history (card payments, transfers, trades, dividends, interest - real merchant/description labels, not just amounts) - so budget categorization and recurring-transaction detection work for Trade Republic the same way they do for a Woob-synced bank. The first sync after connecting pulls your full available history; every sync after that only fetches what's new.

### French banks via Woob

Configure credentials per institution directly from **Settings → Institutions**. Supports any bank available in the [Woob](https://woob.tech) ecosystem.

If your bank requires a confirmation step on first connect (an app approval, or a code sent by SMS/email/app), a **Connecter** button appears next to that institution once the app detects it - no terminal needed, it walks you through whichever step your bank actually needs.

---

## Self-hosted alerts (optional)

Settings → Alertes can notify you (net worth threshold crossed, a loan nearly paid off, a sync failure) via push notification and email. By default that means the public [ntfy.sh](https://ntfy.sh) and your own Gmail/Outlook/other SMTP account - nothing below is required. If you'd rather run both yourself, this project ships two more **optional** Compose services, off by default:

```bash
docker compose --profile ntfy --profile mail up -d
```

### Push notifications (ntfy)

```bash
docker compose --profile ntfy up -d ntfy
```

Starts a private ntfy server on port `${NTFY_PORT:-8090}` with `auth-default-access: deny-all` - unlike the public server, nobody can read or publish to any topic without a token. One-time setup:

```bash
docker compose exec ntfy ntfy user add --role=admin youruser
docker compose exec ntfy ntfy token add youruser
# prints: token tk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx created for user youruser, never expires
```

In Settings → Alertes, set **URL du sujet ntfy** to `http://your-server:8090/<any-topic-name>` (or through your reverse proxy's HTTPS URL, see below) and **Jeton d'authentification ntfy** to the `tk_...` token above. Point your phone's ntfy app at the same server + topic + token to receive them.

#### Exposing ntfy to the internet

Your phone needs to reach `ntfy` from outside your home network to get notifications away from home - `mail` doesn't (it only makes outbound connections, no port forwarding needed for it at all). Two ways to do that, pick one:

- **Reverse proxy + port forward** (public exposure) - point a subdomain (e.g. `ntfy.yourdomain.com`) at this container's port through whichever reverse proxy you already use for the main app (Nginx Proxy Manager, Caddy, Traefik - see "Securing access" above), with a real TLS cert, and forward that port on your Freebox to your server. Once this is up, use the HTTPS URL (not `http://your-server:8090`) in both Settings and the phone app.
- **Tailscale/WireGuard instead of public exposure** (recommended if you already have one, or are willing to set one up) - add `ntfy` to your tailnet and use its Tailscale address/hostname. Your phone reaches it from anywhere exactly like the reverse-proxy option, but the container is never reachable from the public internet at all, which sidesteps everything below.

**If you go the public-exposure route, know what `deny-all` does and doesn't cover.** It stops anyone without a valid token from reading or publishing to any topic - that was the actual privacy problem with the public ntfy.sh (an easily-guessed topic name), and it's fixed. It does **not** make the server invisible: it's still a real internet-facing service, so ordinary hygiene applies - keep the image updated (`docker compose --profile ntfy pull ntfy && docker compose --profile ntfy up -d ntfy` periodically), always use the HTTPS URL through your reverse proxy rather than the bare `http://` port, and treat the admin account you created (`ntfy user add --role=admin`) like any other admin credential - it has full read/write access to every topic, the same way `AUTH_PASSWORD` gates this app itself. If you don't need it reachable by anyone but your own devices, the Tailscale option above removes this whole category of risk instead of mitigating it.

### Email (self-hosted mail server)

Requires a domain you control (for the DNS records below) and works best from a real server, not a residential connection - see the caveat at the end of this section.

```bash
docker compose --profile mail up -d mail
docker compose exec mail setup email add alerts@yourdomain.com <a-password>
docker compose exec mail setup config dkim domain yourdomain.com
```

Then **recreate** the container (not just restart it - a plain restart doesn't reliably reload the new DKIM config, confirmed while building this):

```bash
docker compose --profile mail up -d --force-recreate mail
```

Get the DNS TXT record value to publish:

```bash
docker compose exec mail cat /tmp/docker-mailserver/opendkim/keys/yourdomain.com/mail.txt
```

Add these DNS records at your registrar (`yourdomain.com` is a placeholder throughout - the DKIM value is the exact output of the command above):

| Type | Name | Value |
|---|---|---|
| TXT | `yourdomain.com` | `v=spf1 a:mail.yourdomain.com -all` - uses `a:` (resolve the hostname each time) rather than a hardcoded `ip4:<address>`, since a homelab's assigned IP commonly isn't static; point `mail.yourdomain.com` at your current IP with the same dynamic DNS mechanism you likely already use to reach this server at all |
| TXT | `mail._domainkey.yourdomain.com` | the `p=...` value from the command above |
| TXT | `_dmarc.yourdomain.com` | `v=DMARC1; p=none; rua=mailto:you@yourdomain.com` (monitoring only to start - tighten to `p=quarantine`/`p=reject` once you've confirmed mail actually arrives) |

As an admin, in Settings → Notifications → **Serveur mail de l'instance**, click **Service mail de ce projet** (fills in `mail`/port `25`) and leave **Utilisateur SMTP**/**Mot de passe SMTP** blank - the `app` container relays through `mail` via the trusted Docker network, not credentials (`PERMIT_DOCKER` in `docker-compose.yml`). Set **Adresse d'expédition** to the address you created above. Each user, you included, then picks **Serveur mail de l'instance** as their Fournisseur and only enters the address their alerts go to.

**Before relying on this**: residential ISPs very commonly block outbound port 25 (anti-spambot policy), and even where it's open, residential IP ranges sit on Spamhaus's PBL - Gmail/Outlook may spam-bin or drop mail from them regardless of correct DNS. Test first:

```bash
docker compose exec mail nc -zv smtp.gmail.com 25
```

If that fails to connect, your ISP is blocking outbound port 25 and this won't work no matter how correct the DNS is - use the Gmail/Outlook preset or a free transactional API instead. If it succeeds, publish the DNS records above and check your setup with [mail-tester.com](https://www.mail-tester.com) before trusting it for real alerts. Also check whether your ISP lets you set reverse-DNS (PTR) for your assigned IP to `mail.yourdomain.com` - it matters for deliverability and is usually configured through your ISP's account panel or support, not your domain's own DNS zone.

---

## CSV import

For checking/savings/meal-voucher accounts not covered by auto-sync (foreign banks, cash accounts, migrating from Excel or Finary…), open the account and use one of the two import buttons. Both preview rows before import - likely duplicates are flagged and unchecked by default, but you can still select them.

**Import transactions** - columns `date`, `label` (or `libellé`/`description`), `amount` (or `montant`). Amount positive = credit, negative = debit. Flags a row as a likely duplicate when its date, label, and amount all match an existing transaction.

**Import balance history** - columns `date`, `balance` (or `solde`/`montant`/`valeur`). One point per date; this backfills both the account's balance chart and the dashboard's net worth history. Flags a row as a likely duplicate when a balance is already recorded for that date.

Both accept dates as `YYYY-MM-DD` or `DD/MM/YYYY`.

---

## Public REST API

Read-only, versioned under `/api/v1/` - for a Home Assistant sensor, a custom dashboard, or anything else that wants programmatic access without your app password or a browser session.

1. **Settings → API → Créer une clé** - name it (e.g. "Home Assistant"), then copy the key. It's shown in full every time you view it (unlike a "shown once" token), so you can always come back and copy it again.
2. Call an endpoint with it as a bearer token:

```bash
curl -H "Authorization: Bearer fnlb_..." https://your-instance/api/v1/net-worth
```

| Endpoint | Returns |
|---|---|
| `GET /api/v1/net-worth` | Current net worth, gross assets, liabilities, latent tax, allocation breakdown |
| `GET /api/v1/net-worth/history` | Daily net worth series (for a graph) |
| `GET /api/v1/accounts` | Every account's current value |
| `GET /api/v1/transactions?limit=&accountId=` | Recent transactions (`limit` defaults to 20, capped at 100) |

Revoke a key any time from the same Settings section - it stops working immediately. Deliberately read-only and limited to these four endpoints for now (no transactions/budgets/holdings export) - a leaked key should only ever expose a glanceable summary, not a full financial history.

---

## Installable & offline

Open the app in a mobile or desktop browser and use "Add to Home Screen" / "Install" - it behaves like a native app (its own icon, no browser chrome).

Pages you've already visited stay viewable without a connection - but only when the [built-in password](#securing-access) is off (the default). With it on, offline viewing is disabled on purpose: falling back to a cached page on a network failure would bypass the session check that page normally goes through, so a session that expired or was revoked could otherwise still show real data. Switching themes (Réglages → Apparence, dark by default) or languages while genuinely offline can show a stale version until you're back online - it corrects itself on the next successful load.

---

## Securing access

By default the app is open - intended for local networks, VPNs, or a reverse proxy that handles authentication.

### What is encrypted, and what is not

Stored credentials - bank logins and passwords, Trade Republic PINs, 2FA secrets, the SMTP password, the ntfy token, and share-link / API-key / invitation tokens - are encrypted at rest (AES-256-GCM). A database dump, a leaked backup or a stolen disk yields none of them. Account passwords are bcrypt-hashed and are not recoverable by anyone.

**Account names, balances and transactions are not encrypted.** The app sums and groups them in SQL, and the alert checks compute your net worth on a schedule with nobody logged in; encrypting them would end both. Anyone with database access to your server can read them - which on a self-hosted instance means you.

**That matters if you invite other people.** You can technically read your users' balances and transactions. You cannot read their bank passwords or their 2FA secrets, but you run the machine that can. Tell them; it is a normal trust relationship between people who know each other, and a surprising one otherwise. Running an instance for strangers is a different proposition again - see `SECURITY.md`.

No configuration is needed: the key comes from `NEXTAUTH_SECRET` unless you set a dedicated `ENCRYPTION_KEY`. Existing data is encrypted automatically the first time the new version starts. **If you rely on the derived key, never rotate `NEXTAUTH_SECRET`** - the stored credentials become unreadable. Set `ENCRYPTION_KEY` to keep the two independent.

### Sessions, limits and the activity log

- **Sign out everywhere** (Settings → Security) ends every session on every device without touching your data. Use it if a device is lost; a session otherwise stays valid for 30 days. An admin can do the same for another user.
- **Failed logins are rate-limited** per IP and username, and the counter survives a restart.
- **An activity log** records logins, invitations, backup downloads, bank configuration and user deletions. You see your own; an admin sees the instance.
- **An admin can require 2FA** for everyone on the instance.

### Built-in password

```env
AUTH_ENABLED=true
AUTH_PASSWORD=your_password
```

For better security, use a bcrypt hash instead of a plaintext password:

```bash
# Generate a hash
htpasswd -bnBC 10 "" your_password | tr -d ':\n'
```

```env
AUTH_ENABLED=true
AUTH_PASSWORD_HASH=<generated hash>
```

### Two-factor authentication (2FA)

With `AUTH_ENABLED=true`, optionally enable TOTP-based 2FA from Settings → Two-factor authentication - scan the QR code with any authenticator app (Google Authenticator, Aegis, etc.), confirm with a code, and save the 8 one-time backup codes shown once. No extra env vars needed.

**Locked out** (lost your authenticator device and all backup codes)? Connect directly to the database and clear it, then restart. 2FA is per user, so pass the username of the account to unlock (the instance owner's row is `user-owner` if it never got a username):

```bash
docker compose exec db psql -U appuser -d finalibaba -c \
  "UPDATE \"User\" SET \"totpEnabled\" = false, \"totpSecret\" = NULL, \"totpBackupCodes\" = '{}' WHERE username = 'yourusername';"
```

Same idea as resetting `AUTH_PASSWORD` - this app trusts whoever has shell access to your own server.

### Reverse proxy (recommended for internet-facing installs)

Any of these work out of the box:

- **Nginx Proxy Manager** - Basic Auth tab
- **Caddy** - `basicauth` directive
- **Traefik + Authelia / Authentik** - full SSO
- **Cloudflare Access** - zero-trust, free up to 50 users

### VPN (simplest)

Use **Tailscale**, WireGuard, or OpenVPN - no auth config needed.

---

## Multiple users (optional)

Everything below needs `AUTH_ENABLED=true`. **With authentication off, none of it exists** - no login, no user list, no sharing UI - and the app behaves exactly as it did before v2.0. That's deliberate: a single-user instance on a private network shouldn't have to think about any of this.

### Turning it on for an existing instance

Set `AUTH_ENABLED=true` and restart. On first visit you'll be asked to choose a username and password:

> **Create your admin account** - your existing data will be attached to it.

That sentence is literal. Every account, transaction and setting already belongs to a hidden owner row created when you upgraded; this screen only sets credentials on that row. Nothing is moved, copied or re-assigned, so there is no half-migrated state to recover from if it goes wrong.

If you were already using `AUTH_PASSWORD` / `AUTH_PASSWORD_HASH`, login keeps working unchanged and Settings shows a "finish setting up your account" banner instead. Once you set a password in the app, **the DB password wins and the env var is ignored** - two valid passwords for one account is a weakest-link problem, not a convenience.

### Inviting someone

Settings → **Users** → *Invite*. You get a single-use link, valid 48 hours, that grants nothing until it's used. The invitee opens it and picks their own username and password.

**You never choose anyone else's password**, and it never travels through a second channel. Each new user starts with a completely empty portfolio.

### Sharing

Two different things, on purpose:

| | **Portfolio sharing** | **Account co-ownership** |
|---|---|---|
| Where | Settings → Portfolio sharing | The account's own page |
| Scope | Everything you own | One account |
| Access | Read-only | Read **and write** |
| For | "My partner can see my net worth" | A genuinely joint account |

**Portfolio sharing** puts a switcher at the top of the other person's sidebar. When they select your portfolio, the dashboard, accounts, analytics and transactions show *your* data with every edit control gone. They can't change anything, and revoking is immediate - even for a tab they already had open.

**Co-ownership** makes a joint account appear in both portfolios, pointing at the same underlying data. Either of you can categorize a transaction on it or import a CSV. Only the account's original owner can add or remove co-owners. Removing someone also deletes their alert rules and goals for that account - otherwise they'd keep getting notified about a balance they can no longer see.

Both are invitation-based: you share with a username, so the person has to already exist on your instance.

### What stays with the first user

> [!WARNING]
> **Don't turn `AUTH_ENABLED` back off once you have several users.** With no login, the app resolves every visitor to the owner account - admin rights included. Other people's portfolios aren't exposed (nobody can authenticate as them any more), but they do become unreachable, and yours becomes readable by anyone who can reach the app.

Bank credentials in `.env` (`LCL_LOGIN`, `TR_PHONE`) belong to the instance owner, so only they can run or re-authenticate those syncs. **The imported data is unaffected** - an env-synced account is co-ownable and shareable exactly like a manual one.

This doesn't limit what anyone else can connect: every user adds their own banks from Settings, through Woob, GoCardless, or (since v2.1) Trade Republic, each with their own credentials and their own accounts.

Database backup and restore are admin-only: they cover the entire instance, including other people's data.

---

## Updating

```bash
# Pull pre-built images (recommended)
docker compose pull && docker compose up -d

# Or rebuild from source
git pull && docker compose up -d --build
```

Migrations are applied automatically on startup.

---

## Backup & restore

Two equivalent ways to back up your data - a full `pg_dump` of the database, so schema and data always stay consistent.

**From the UI:** Settings → Backup & restore → *Download a backup* / *Restore*. Restoring is destructive and requires confirmation.

**Encrypt the file** (recommended if it leaves the server at all): type a passphrase next to the download button. The backup is then unreadable without it - balances and transactions included, not just credentials - and comes down as `.sql.gz.enc`. You are asked for the same passphrase when restoring.

> Write the passphrase down somewhere other than the server. There is no recovery: forget it and the backup is gone. Leave the field empty for a plain backup, which is what earlier versions produced and still restores fine.

**From the command line** (scriptable, good for cron):

```bash
./scripts/backup.sh                          # writes backups/finalibaba_<timestamp>.sql.gz
./scripts/restore.sh backups/finalibaba_20260713_120000.sql.gz
```

`restore.sh` asks for confirmation before replacing all current data, and briefly stops the `app`/`sync` containers during the restore so nothing writes concurrently. Do this before every upgrade.

---

## Roadmap

See [ROADMAP.md](ROADMAP.md).

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). The [architecture site](https://loicserre.github.io/finalibaba-selfhosted/), regenerated at each release, maps services, HTTP routes, folders, database tables and libraries, and shows which files read or write each table.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md), from v2.1.0 onwards - free to self-host, modify and share for any noncommercial purpose, which includes running it for your own finances or your family's. Commercial use needs a separate licence; just ask.

Everything up to and including **v2.0.1** was released under [AGPL-3.0](LICENSE-AGPL-3.0) and stays that way permanently - a licence already granted cannot be withdrawn.
