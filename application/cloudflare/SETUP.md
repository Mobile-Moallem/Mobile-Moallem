# Independent Cloudflare setup

This configuration is prepared but not deployed or verified in an owner-controlled Cloudflare account.

1. Create separate staging and production D1 databases and private R2 buckets in the church's account. Never reuse production storage bindings in staging. The one exception is the season-icon bucket `mobile-moallem-season-icons` (binding `SEASON_ICONS`), which both Workers share on purpose so an icon uploaded on either site shows on both. It holds only season icons and `season-icons/manifest.json`. Create it before deploying a version whose `wrangler.jsonc` binds it.
2. Fill in wrangler.jsonc with the D1 ID, bucket name and your custom domain route. The configuration disables workers.dev; attach a staging custom domain before deploying.
3. Import the verified full-database.sql into an EMPTY database. Do not run original migrations on top of that dump. Keep the SQL migration files for schema history and future changes.
4. Upload each backup media object under its original key. Preserve HTTP and custom metadata from objects.json. Sidecar JSON files are metadata, not extra bucket objects. Keep the bucket private: the Worker controls public/private media access.
5. In Cloudflare Zero Trust, create a self-hosted Access application covering ONLY your staging hostname's /signin path, including its query strings. Do not protect the public reader or bypass this path. Allow only the intended editor emails, using an individual identity provider or email one-time PIN. Set the session duration deliberately.
6. Set ACCESS_TEAM_DOMAIN to the exact https://YOUR-TEAM.cloudflareaccess.com issuer and ACCESS_AUD to that application's audience tag. The Worker verifies signed tokens; it does not trust email headers. Users also have to be in the editor allowlist at the start of dist/server/index.js. Preserve the original owner's email in imported project records. The adapter never treats an arbitrary new provider's account ID as the old Sites owner ID.
7. Deploy the standalone entrypoint cloudflare/worker.mjs, not dist/server/index.js directly. Without Access configuration, the public reader can operate but editor access fails closed.
8. Verify staging with real accounts: anonymous completed hymns work; private drafts, project lists, uploads and writes are blocked anonymously; each approved editor can sign in at /signin and view My Projects; unapproved users are denied; logout removes access; a forged Sites identity header never grants access. Check audio seeking and saved edits after reload. Do not make arbitrary changes to production hymn data for this test.
9. Repeat using separate production resources and Access application/AUD. Confirm backups and rollback before DNS cutover. Configure deployment credentials/pipeline only after staging passes.

The original Sites product remains separate and has not been migrated by these files. The existing UI route names are retained for compatibility; independent hosting uses Cloudflare Access instead of ChatGPT sessions. Configure your Access application so its cookie is available to the same-origin API requests. Confirm this with browser QA before production release.

Official references:
- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/
- https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/
- https://developers.cloudflare.com/r2/objects/upload-objects/

## Recording restore helper

Run `python3 ../migration/upload-r2.py` to validate local backup objects without network access. For a real upload, install boto3, set `R2_ENDPOINT_URL`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` privately in your environment, then run `python3 ../migration/upload-r2.py --upload`. Use bucket-scoped credentials for a NEW EMPTY staging bucket. The helper refuses a nonempty destination, preserves metadata and downloads every uploaded object to compare its hash. It does not modify the original Site.

## Two-step sign-in for editors

Editors sign in at `/admin` (or the **Security** link in the top bar). Step 1 is Cloudflare Access, as above. Step 2 is one of the editor's own ways, added on the Security page at `/admin/security`:

| Way | Needs setup? |
| --- | --- |
| Passkey (Face ID, Touch ID, Windows Hello, phone, security key) | No |
| Authenticator app on a phone (6-digit codes) | No |
| Email code | Yes: a `send_email` binding named `EMAIL` and `MFA_EMAIL_FROM` |
| Text message code | Yes: Twilio secrets |

The first way an editor adds also makes 10 single-use recovery codes. Once an editor has a way, the Worker only gives them editor rights with a confirmed two-step session (12 hours, `__Host-mm_2fa` cookie, stored hashed in D1). Signing out ends it on the server. Staging and live use separate databases, so each editor adds their ways on each site. Passkeys are tied to the site's host name.

Settings (`wrangler.jsonc` vars unless noted):

- `REQUIRE_2FA`: `"false"` lets each editor opt in. Set `"true"` once everyone has added a way; editors without one are then sent to the Security page and can't edit until they add one. Staging has it on, because staging can see (and will later push to) the live site's data.
- `LIVE_DB` and `LIVE_MEDIA` (staging only): the live site's database and media bucket. **Staging vs live** (in the Editor menu) uses them to list every hymn, category and season that differs between the two sites; it copies chosen parts of an item from staging to the live site (**Push to live site**) or back (**Bring back to staging**), with the files they use, and keeps what it replaced so the last copy can be undone (table `live_sync_history` in staging's database). A hymn is pushed only once it is marked complete on staging. Previews and production don't get these bindings.
- The live site (`SITE_ENVIRONMENT` `production`) can't be edited: every write to the API is refused except visitors' error reports. Editors there see the public view and a link to staging. Error reports are read and answered from staging (it reads the live database). Update Log notes are approved on staging; a note waits until its change is pushed, and approved updates are written to both sites. Locally, `LOCAL_LIVE_DIR=<folder>` gives `npm run dev` a second data folder to stand in for the live site.
- `SITE_ENVIRONMENT`: `staging`, `preview` or `production`. Shows the Staging/Live banner. On `staging` and `preview` (and any `staging.` or `workers.dev` host) the whole site is for signed-in editors only: everyone else is sent to `/admin` to sign in, API calls get 403, and pages are marked `noindex`. Season settings (icons, Coming Soon! locks and card order) are edited on staging and saved as a draft (`season-settings/draft.json` in the shared `SEASON_ICONS` bucket); **Push to live site** copies it to `season-settings/live.json`, which production shows. Production and previews can't change them. `LIVE_SITE_URL` and `STAGING_SITE_URL` override the links.
- `MFA_ENCRYPTION_KEY` (secret, optional, recommended): 32 random bytes in base64 (`openssl rand -base64 32`). Encrypts authenticator-app secrets in D1. Set it before anyone adds an authenticator app; if it is removed later, those apps stop working.
- Cloudflare Turnstile (optional): `TURNSTILE_SITE_KEY` (var) and `TURNSTILE_SECRET_KEY` (secret). When both are set, a mostly invisible Cloudflare check runs before any email or text code is sent.
- Email codes: enable Email Routing on the zone, verify each editor's address as a destination (or use Cloudflare Email Service), add `"send_email": [{ "name": "EMAIL" }]` and set `MFA_EMAIL_FROM` to an address on your domain.
- Text codes: secrets `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID`. Text messages are the weakest way; prefer passkeys.

Set secrets with `npx wrangler secret put NAME` (add `--env production` for live).

Limits: at most 5 codes sent and 10 wrong tries per editor per 15 minutes; each sent code lasts 10 minutes and allows 5 tries. The Security page lists recent sign-ins and failures (kept 90 days).

Locked out with no recovery codes? An owner can clear that editor's ways from the database. They then sign in with Cloudflare alone and add new ways:

```
npx wrangler d1 execute mobile-moallem-staging --remote --command "DELETE FROM admin_mfa_factors WHERE email = 'editor@example.com'"
```

Use `mobile-moallem-production --env production` for live. The tables are created automatically on first use; `drizzle/0007_admin_two_step.sql` records them.

Local preview: two-step sign-in works at `http://localhost:PORT/admin` after the local password sign-in. Email and text codes are printed in the terminal. Use `localhost`, not `127.0.0.1`, for passkeys.
