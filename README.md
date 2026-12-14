# Facet Gem Auctions

Facet is a Next.js-only application. The App Router serves the site and API endpoints, and Supabase provides Postgres storage and email/password authentication. There is no separate frontend or backend server.

## Project layout

- `app/` contains the Next.js pages and API route handlers.
- `app/api/` contains the server-side API, including password registration and login, auction, channel, and notification routes.
- `public/` contains the marketplace UI assets, styles, and browser scripts.
- `lib/` contains shared server-side Supabase and API helpers.
- `supabase/migrations/` contains the Postgres schema, security policies, and transactional bidding functions.

## Local development

1. Install Node.js 20.9 or newer.
2. Create a Supabase project and run all SQL files in `supabase/migrations/` in filename order in the Supabase SQL Editor.
3. Copy `.env.example` to `.env.local` in the repository root and fill in the project URL, publishable/anon key, and service-role key. Keep the service-role key server-side and out of source control.
4. In Supabase Authentication, enable email/password sign-in and turn **Confirm email** off. Registration requires that setting to return a session immediately; the app does not send OTPs or confirmation emails.
5. Run `npm run dev -- --hostname localhost`, then open `http://localhost:3000`.

The existing marketplace UI and styling are kept in `public/`. Browser requests use same-origin Next.js API route handlers. Live updates use the polling API backed by Supabase event rows.

To sign in, open **Sign in** and enter your email and password. New users can select **Create a membership**, provide their details, and choose a password; they are signed in immediately after account creation. Email ownership is not checked, so users should enter an address they control. Accounts created by the previous email-code flow may not have a password; password recovery or conversion is not available in the app yet.

The public auction marketplace is the landing page at `/`. Buyer workspace, seller workspace, and private channels live on `/dashboard?view=buyer`, `/dashboard?view=seller`, and `/dashboard?view=private`; dashboard views require a signed-in account. From the dashboard, navigation changes the `view` query parameter and never uses URL hash routes.

The currency control shows one currency at a time. Auction values remain stored in USD; the LKR display uses a fixed reference rate of LKR 300 per USD.

To populate a test account, first create a membership, replace the example email in `supabase/seed.sql`, and run the script in the Supabase SQL Editor. It creates clearly labeled sample bids, auction lots, channel memberships, announcements, and notifications owned by that account. The script is safe to rerun. Seed data is not production data; do not run it in a production project.

## End-to-end test walkthrough

1. Create a test account using **Create a membership**, then sign in with that email and password. In Supabase, confirm the account has a profile and that the required migrations have been applied. Do not use a production project for sample data.
2. To populate the buyer and seller workspaces, replace the email placeholder in `supabase/seed.sql` with the signed-in account's email and run the script in the Supabase SQL Editor. Reload the app. The public marketplace includes active sample lots; the buyer workspace shows sample bid activity and channel membership; the private workspace has a sample channel, announcement, open bid, and sealed bid; the seller workspace shows lots owned by the signed-in account.
3. **Buyer / public auction:** open a public lot, choose a bid amount above the displayed minimum, and submit. Verify the bid appears in the lot history and Buyer Workspace. A bid close to the deadline may extend the closing time by the configured anti-sniping interval. When the lot closes, the highest bid only wins if its reserve is met.
4. **Seller / auction:** open Seller Workspace and create an auction lot. Publishing requires a verified signed-in account and an active license. The sample license is `under_review`; licenses are currently stored in browser local storage and are not reviewed or verified by a backend, so this is a prototype gate rather than a production compliance process.
5. **Private channel:** use the seeded `Demo · Ceylon Collectors` channel to test member-only access. Open bids update the visible high bid. A sealed bid is visible only to its bidder; other members can see that sealed offers exist, not the amount or bidder. The seeded pending channel membership lets you verify pending-access display. Channel owners can manage members and lots.
6. **After an auction:** a qualifying winner appears in Buyer Workspace when the auction has ended and the reserve is met (public lots). The order stages and dispatch controls are demonstrative only. No real payment, escrow, fee collection, shipping, payout, or fulfillment provider is integrated; those steps must not be treated as completed transactions.

For a real purchase/sale workflow, verify auth and authorization against the configured Supabase project, then integrate and test payment/settlement, seller license review, shipping, and fulfillment before accepting live transactions. The current fixed-price catalog, order stages, license submissions, and settlement queue use browser storage and are not backed by transactional APIs.

Marketplace refresh behavior: public lots are fetched on entry and every 60 seconds while visible; live event fallback polling runs every 15 seconds. The client deduplicates simultaneous list requests, ignores stale filter responses, and keeps the last successful results visible if a refresh fails.

For Vercel, import the repository as a Next.js project and set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in the project environment. Apply the migrations before enabling account registration. Never expose the service-role key to the browser.

The security migrations add row-level policies, correct bid idempotency, restrict channel lot creation to owners/admins, hide sealed-bid bidder IDs, and bind profile creation to a server-side pending registration. Existing identity records are never linked based only on user-supplied profile metadata; account recovery requires a trusted support process. The legacy Python/FastAPI application and local SQLite database are not part of this project.

The Next.js API uses the service-role key only on the server and performs its own authentication and authorization checks. Do not copy that key into any `NEXT_PUBLIC_*` setting. Having both migrations applied and the environment values in place is required before authenticated auction features work; the routes have not been integration-tested against your live Supabase project.

## Validation

```powershell
npm run typecheck
npm run build
npm audit --omit=dev
```
