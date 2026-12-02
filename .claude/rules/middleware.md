---
paths:
  - "proxy.ts"
  - "lib/auth.ts"
  - "lib/auth-context.ts"
---

# Middleware and auth gating

- **Middleware (`proxy.ts`, selfhosted-specific)**: auth exemptions live in the tested `isAuthGated`; anchor every alternative (`(?:\/.*)?$`) or a prefix like `/icon-512999` bypasses auth. Detect auth denials by response shape (`isAuthDenial`), never `instanceof NextResponse` - next-auth bundles its own copy, and that bug made every page public in v2.10.6-v2.11.0. `script-src` uses a per-request nonce.
