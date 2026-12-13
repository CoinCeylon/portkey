# Portkey backend

One Express service handles email identity, organiser profiles, local event drafts, event-scoped staff access, and optional student verification and Midnight issuance. The frontend can integrate against the [OpenAPI specification](openapi.json). The existing frontend lives in [`web/`](../../web/).

## Run locally

Use Node.js 22.23.5 and npm 10.9.9. The installed runtime provided SQLite 3.54.1 through `node:sqlite`. Node 22 emits an experimental-feature warning for that module.

```bash
cd apps/backend
npm ci
cp .env.example .env
openssl rand -hex 32
```

Put the generated hex in `AUTH_KEY_HEX` and fill in the SMTP settings in the ignored `.env` file. Use authorized SMTP credentials and a verified sender. Startup checks SMTP connectivity, TLS, and authentication before starting the HTTP listener. Port 465 uses implicit TLS. Other SMTP ports require STARTTLS.

```bash
npm start
curl --fail http://localhost:4000/api/v1/health
curl --fail http://localhost:4000/api/v1/ready
```

The default bind address is `127.0.0.1:4000`. `npm run dev` enables file watching. Set `PORT` to use another available port. For local browser requests, use the same hostname for both apps, such as `http://localhost:3000` and `http://localhost:4000`. Set `FRONTEND_ORIGIN` to that exact frontend origin. The browser client uses `credentials: "include"` and sends the `X-CSRF-Token` from OTP verification or `GET /auth/me` on authenticated writes.

```bash
npm run typecheck
npm test
```

The integration tests use actual HTTP listeners and SQLite. Tests inject a synthetic email adapter directly into the app. The server entry point always uses SMTP.

## Student eligibility and Midnight issuance

The [B4 runbook](../../docs/student-eligibility.md) covers local Ledger 9 setup, the student CLI, API examples, issuer recovery, and the real chain test. Leave the student settings commented out to start the existing email, event, and scanner API independently of Midnight.

## Purchase authorization and event registration

See the [purchase API runbook](../../docs/purchase-api.md) for owner registration, session-bound wallet challenges, purchase authorization recovery and Cardano builder configuration.

## Wallet-authorized gate sessions

See the [gate session runbook](../../docs/gate-sessions.md) for ticket identity, wallet consent and expiry. The [signed QR runbook](../../docs/gate-qr.md) covers the browser signing SDK and scanner validation. Gate challenge creation, activation, and QR validation require an authoritative Cardano ticket ownership provider. QR validation reports `verified_not_admitted`. The [check-in runbook](../../docs/gate-checkins.md) covers atomic reservations and status. The [redemption runbook](../../docs/gate-redemption.md) covers the opt-in Cardano worker and durable transaction recovery. Use the [funded demonstration guide](../../docs/funded-demo.md) for an isolated operator setup.

## Modules and database

| Path | Responsibility |
| --- | --- |
| `src/app.ts` and `src/server.ts` | App construction, REST routes, startup and shutdown |
| `src/config.ts`, `src/http.ts`, and `src/mail.ts` | Environment and request validation, error handling, allowlisted request logs, and SMTP |
| `src/db.ts` and `migrations/` | SQLite opening, versioned migrations, and transactions |
| `src/auth.ts` | Shared accounts, OTP challenges, limits, sessions, and CSRF |
| `src/events.ts` | Organiser onboarding, owner-scoped drafts and edits, and the public catalog |
| `src/staff.ts` | Invitations, assignments, revocation, and scanner access |
| `src/gate-sessions.ts` and `src/ticket-ownership.ts` | Wallet-authorized gate sessions and the Cardano ownership provider contract |
| `src/gate-qr.ts` | Temporary-key signature, scanner assignment, session and live ticket validation |
| `src/gate-checkins.ts` | Atomic ticket reservations and event- and gate-scoped status |
| `src/gate-redemption.ts` and `src/ticket-redemption.ts` | Internal transaction preparation, submission and canonical recovery through a trusted Cardano adapter |
| `src/student-eligibility.ts` and `src/student-issuance.ts` | Student OTP, credential reservation, and durable issuance reconciliation |
| `test/backend.test.ts` | HTTP integration tests using synthetic accounts |

| Tables | Contents |
| --- | --- |
| `schema_migrations` | Applied schema versions |
| `users`, `organiser_profiles` | Unique normalized email identity and optional organiser profile |
| `otp_challenges`, `rate_limits`, `sessions` | Keyed OTP digests and attempt counts, scoped quota buckets, and hashed session tokens |
| `wallet_challenges` | Short-lived session bindings, exact wallet consent payloads, attempt counts and consumption state |
| `gate_sessions` | Ticket and temporary public key binding, originating login, expiry, revocation and observed ownership point |
| `gate_checkins` | Durable reservations keyed by canonical Cardano ticket identity |
| `gate_redemptions` | Single-attempt redemption tracking with transaction identity, recovery schedule, leases and confirmation evidence |
| `cardano_gate_redemptions` | Cardano relayer redemption status keyed by ticket asset |
| `events`, `ticket_tiers` | Owner, schedule, visibility, policy, and ordered lovelace-priced tiers |
| `event_staff`, `invitations` | Event and optional gate assignments, recipient-bound invitation digests, and invitation lifecycle |

SQLite applies migrations in a transaction, enables foreign keys and WAL, and indexes permission lookups, listing, and expiry. The default database and its sidecars are ignored. Protect database files and backups because they contain account and invitation email addresses.

## API flows

All paths below are relative to `/api/v1`. See the [OpenAPI specification](openapi.json) for bodies, responses, status codes and permissions.

| Endpoint group | Access and behavior |
| --- | --- |
| `/health`, `/ready` | Public liveness and database readiness |
| `/auth/otp/request`, `/auth/otp/verify` | Start and complete the shared sign-in flow |
| `/auth/me`, `/auth/logout`, `/users` | Read the current account and revoke the current session |
| `/organiser/profile` | Authenticated users can create or update their own organiser profile |
| `/events`, `/events/{eventId}` | Public local catalog, authenticated owned listing, and owner-scoped draft management |
| `/events/{eventId}/staff`, `/events/{eventId}/invitations` | Owner-scoped invitations, assignment listing, and revocation |
| `/invitations/accept` | Consume an invitation using the verified recipient account |
| `/scanner/events`, `/scanner/events/{eventId}` | Owners and assigned scanners read operational details for their permitted events and gates |

New events start as drafts. Setting `visibility` to `listed` adds them to the local catalog. `chainStatus` reports Midnight registration independently of catalog visibility. Event IDs are lowercase UUIDv4 values compatible with Midnight's event encoding. Timestamps accept RFC 3339 offsets and are returned in UTC alongside the IANA time zone. Prices are nonnegative integer lovelace values. For student tiers, the API reports one claim per credential per event. Local resale caps are 10,000–15,000 basis points of face value and royalties are 0–2,000 basis points, matching the existing frontend draft bounds. Cardano enforcement belongs to a later milestone.

### curl examples

The examples use Bash and `jq`. Use an authorized recipient mailbox and keep the cookie jar private.

```bash
api=http://localhost:4000/api/v1
origin=http://localhost:3000
jar=$(mktemp)
trap 'rm -f -- "$jar"' EXIT
read -r -p 'Account email: ' account_email

jq -nc --arg email "$account_email" '{email:$email,portal:"organiser"}' |
  curl --fail-with-body -sS "$api/auth/otp/request" -H "Origin: $origin" \
    -H 'Content-Type: application/json' --data-binary @-

read -rs -p 'Email code: ' otp
printf '\n'
csrf=$(printf '%s' "$otp" |
  jq -Rsc --arg email "$account_email" '{email:$email,portal:"organiser",code:.}' |
  curl --fail-with-body -sS -c "$jar" "$api/auth/otp/verify" -H "Origin: $origin" \
    -H 'Content-Type: application/json' --data-binary @- | jq -er .csrfToken)
unset otp
curl --fail -sS -b "$jar" "$api/users" -H "Origin: $origin"

curl --fail-with-body -sS -b "$jar" "$api/organiser/profile" -X PUT \
  -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' \
  -d '{"displayName":"Demo organisers"}'

event_id=$(curl --fail-with-body -sS -b "$jar" "$api/events" \
  -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' \
  --data-binary @- <<'JSON' | jq -er .id
{
  "title":"Demo campus concert","description":"An organiser draft.",
  "venue":"Demo auditorium","city":"Gampaha","category":"Campus",
  "startsAt":"2026-12-19T19:00:00+05:30","endsAt":"2026-12-19T22:30:00+05:30",
  "timeZone":"Asia/Colombo","resaleCapBps":10500,"royaltyBps":500,
  "tiers":[{"name":"Student","priceLovelace":7500000,"supply":150,"studentOnly":true}]
}
JSON
)
curl --fail -sS -b "$jar" "$api/events/$event_id" -H "Origin: $origin"
curl --fail-with-body -sS -b "$jar" "$api/events/$event_id" -X PATCH \
  -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' \
  -d '{"visibility":"listed"}'

read -r -p 'Scanner email: ' staff_email
jq -nc --arg email "$staff_email" '{email:$email,role:"scanner",gate:"north-door"}' |
  curl --fail-with-body -sS -b "$jar" "$api/events/$event_id/invitations" \
    -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' --data-binary @-
```

Sign in as the recipient in a separate shell to get its cookie jar and CSRF token, then accept the invitation. In the sign-in commands, use the recipient email and select `scanner`.

```bash
read -rs -p 'Invitation token: ' invitation
printf '\n'
printf '%s' "$invitation" | jq -Rsc '{token:.}' |
  curl --fail-with-body -sS -b "$jar" "$api/invitations/accept" \
    -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' --data-binary @-
unset invitation
curl --fail -sS -b "$jar" "$api/scanner/events" -H "Origin: $origin"
curl --fail -sS -b "$jar" -c "$jar" "$api/auth/logout" -X POST -H "Origin: $origin" -H "X-CSRF-Token: $csrf"
```

## Security assumptions

- Sign-in codes expire after five minutes, allow five wrong attempts, and have a one-minute resend cooldown. Persistent 15-minute quotas limit requests to five per email and 20 per connected IP, and verification to 15 per email and 60 per connected IP. Owner invitation delivery has a 30-per-hour quota. The connected peer supplies the IP scope. Deployments behind a shared reverse proxy will share that IP quota until trusted client IP handling is configured.
- Sessions expire in 24 hours and logout revokes them in SQLite. Cookies are host-only, HTTP-only and SameSite Strict. Local HTTP cookies are scoped to `/api/v1`. HTTPS origins enable Secure cookies. Terminate TLS on a trusted proxy for production and keep browser frontend and API deployments same-site.
- During login, the supplied portal is informational. Organiser onboarding creates a profile on the authenticated account. Scanner authority comes from event ownership or an accepted scanner assignment. Registration staff have their own assignment role. A null gate means event-wide access. Future gate operations must pass the gate and re-check the assignment inside their own protected operation.
- Invitation tokens expire after 24 hours, are delivered by email, and are consumed atomically with assignment creation. A newer invitation replaces a pending invitation for the same event, recipient and role. Revoking an assignment also revokes matching pending invitations.
- Logs contain request ID, method, status and duration. Email authentication demonstrates control of an inbox. Student eligibility requires its own challenge, and student secrets and membership witnesses stay with the student client and its dedicated local prover.
