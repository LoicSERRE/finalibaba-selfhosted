-- UserSettings kept a copy of what v2.0 moved to User and InstanceSettings:
-- the 2FA secret and backup codes, the app-lock challenge and the Web Push
-- keys. Nothing has read these copies since; a secret nobody uses is only one
-- more place to leak it from. The live values are untouched.
UPDATE "UserSettings"
SET "totpSecret" = NULL,
    "totpBackupCodes" = ARRAY[]::TEXT[],
    "appLockChallenge" = NULL,
    "vapidPublicKey" = NULL,
    "vapidPrivateKey" = NULL;
