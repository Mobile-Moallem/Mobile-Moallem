-- Two-step sign-in for editors (cloudflare/mfa.mjs also creates these if missing).
CREATE TABLE IF NOT EXISTS admin_mfa_factors (id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, credential_id TEXT, secret TEXT, target TEXT, counter INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_used_at INTEGER);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admin_mfa_factors_email ON admin_mfa_factors (email);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS admin_mfa_factors_credential ON admin_mfa_factors (credential_id) WHERE credential_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_mfa_sessions (token_hash TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL, method TEXT NOT NULL, user_agent TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admin_mfa_sessions_email ON admin_mfa_sessions (email);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_mfa_challenges (id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL, purpose TEXT NOT NULL, data TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, action TEXT NOT NULL, detail TEXT, ip TEXT, at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admin_security_events_email ON admin_security_events (email, at);
