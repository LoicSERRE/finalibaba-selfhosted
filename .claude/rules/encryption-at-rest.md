---
paths:
  - "lib/domain/crypto-at-rest.ts"
  - "sync/crypto_at_rest.py"
  - "lib/services/api-auth.ts"
---

# Encryption at rest

- **Encryption at rest**: credentials and bearer tokens are AES-256-GCM `enc:v1:` values, written identically by `lib/domain/crypto-at-rest.ts` and `sync/crypto_at_rest.py` (byte-compatible - change both and their cross-language tests together). Tokens are looked up via a `tokenHash` column. Key: `ENCRYPTION_KEY`, else HKDF of `NEXTAUTH_SECRET`.
