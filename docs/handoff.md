# Handoff: UBQ Global Marketplace

Read this first when continuing the project in a new chat. It holds the current state, what is pending, and how the owner likes to work. It contains no secrets.

## How to work with the owner

- The owner is a complete beginner and works mostly from a phone. Give one short numbered step list at a time and ask what the screen shows.
- Never ask the owner to paste secrets (API keys, database address, app passwords, private keys) in chat. Secrets go only into `.env` in the Code panel and into Vercel's Environment Variables. Public values (Circle App ID, Google client ID, wallet address) are fine to share.
- Default network is Arc Testnet. Mainnet work needs the standard mainnet warning first.
- Describe outcomes, not internals. No em dashes. Write "onchain".
- Screenshots of Vercel, Neon, Circle or Google screens often arrive. Read them carefully and point at the exact button.

## What the app is

A global marketplace where anyone can sell goods and services, pay in USDC on Arc Testnet, and sign in with email, Google or a wallet.

- Frontend: React, Vite, TypeScript, Tailwind, wagmi, viem.
- Server: Hono (`server/app.ts`), Postgres on Neon, Circle user-controlled wallets.
- Server entry points: `server/index.ts` (Bun, local), `server/vercel-entry.ts` bundled into `api/index.js` (Vercel). After any change under `server/`, run `bun run build:api` and commit `api/index.js`.
- Trust layer in `server/sec/` with UI in `src/security/` (see README and AGENTS.md).
- Escrow contract `contracts/ServiceEscrow.sol` (62 unit tests passing). It is NOT deployed. It has had automated reviews only, no independent audit.

## Live setup

- Live site: https://ubq-global-marketplace.vercel.app
- GitHub repository: `YoungseriesIP/ubq-global-marketplace` (currently PUBLIC so Vercel's free plan accepts commits; switch back to private after linking the commit email in GitHub Settings, Emails).
- Deploy flow: push from Arc Studio (Integrations menu, GitHub) then in Vercel open the project, Deployments, three dots, Create Deployment, branch `main`, Deploy to Production.
- Arc Studio's own Vercel deploy tool cannot publish the server (static files only). Deploy through GitHub and Vercel.
- Database: Neon project "Ubq global marketplace", region AWS Europe West 2 (London). Vercel functions currently run in Washington DC; the owner can change Function Region to London in Vercel project settings.
- Circle App ID (public): `8cb057c5-7467-5c52-91d8-8f119de4aba3`. Circle is on Testnet.

## Environment variables (names only)

Set in `.env` (local) and in Vercel, Settings, Environment Variables (Production):

- `DATABASE_URL`: Neon pooled connection string. The password was reset once after it appeared in a screenshot.
- `CIRCLE_API_KEY`: server only.
- `VITE_CIRCLE_APP_ID`: public.
- `APP_ENCRYPTION_KEY`: 64 hex characters, encrypts staff authenticator secrets.
- `ADMIN_BOOTSTRAP_ADDRESSES`: first admin wallet address(es).
- `VITE_GOOGLE_CLIENT_ID`: NOT set yet (see below).
- Optional later: `ALCHEMY_API_KEY` (planned: steadier payment checks and payment alerts), `VITE_ESCROW_ADDRESS` (after escrow deploy).

## Done and verified

- Marketplace, services directory, country filter, local-currency display, multi-vendor shops, orders.
- Wallet sign-in works on the live site. Staff console works for the owner (admin role, authenticator set up).
- Security layer tested: 22 unit tests (`bun run test:unit`), 59 live checks (`bun run test:security`, uses throwaway data in the real database), and 11 checks against the live site.
- A scan found no secrets in the repository, the built files or the server bundle.

## Email sign-in status (unfinished)

- Circle Console, Wallets, User Controlled, Configurator, Email: SMTP is set to Gmail (`smtp.gmail.com`, port 587) using a dedicated marketplace Gmail account and a Google app password. The owner has this account; its address is in Circle's settings.
- "Send test email" works and reaches real inboxes, but the sample code is always `ABC-123456`.
- REAL sign-in codes never arrive. The marketplace Gmail Sent folder holds only sample emails. Circle's logs show `POST /v1/w3s/users/email/token` succeeding, and the Circle sign-in window opens and shows a code prefix, but no real email is sent.
- Earlier (with Mailtrap sandbox SMTP, tested from the Arc Studio preview) real codes did arrive. Untested idea: pass `email: { email }` in the SDK `loginConfigs` in `sendEmailCode` (`src/auth/AuthContext.tsx`), as Circle's tutorial does. The installed SDK types do not list that field.
- Next options: test with Mailtrap again to see if Gmail is the cause; check the bell icon in the Circle Console; contact Circle support. A ready message with request IDs `9e403b904c29fd335d3a88ca3f42dd3c` (2026-11-16 19:53:29 UTC) and `3400ac1e19ff5e73def9b299f4ed4f66` (19:43:17 UTC) was given to the owner.
- Real inbox email at scale will need a verified sending domain (Mailtrap sending or similar). The owner has no budget for a domain yet. Gmail SMTP is capped near 500 emails a day.

## In progress right now: Google sign-in

Goal: users tap Continue with Google, no emailed code.

1. Google Cloud: create project, Google Auth Platform, OAuth client (Web application), authorized redirect URI `https://ubq-global-marketplace.vercel.app`, then Audience, Publish app. Copy the Client ID.
2. Circle Console: Wallets, User Controlled, Configurator, Authentication Methods, Social Logins, Google: paste Client ID (Web).
3. Vercel: add `VITE_GOOGLE_CLIENT_ID` (Production), redeploy. The server serves it from `/api/config`, so no code change is needed.
4. Test on the live site (Google sign-in will not work inside the Arc Studio preview frame).

The owner had been told these steps and had not yet reported finishing step 1.

## Still to do

- Finish Google sign-in (above) and resolve real email codes.
- Link the commit email to GitHub, then make the repository private again.
- Deploy the escrow contract (testnet) and set `VITE_ESCROW_ADDRESS`.
- Alchemy key for payment verification and payment alerts.
- Not built, needs provider accounts and legal review: KYC and KYB, sanctions and wallet screening, real-inbox alerts, independent contract audit, penetration test.
- Services directory data (reviews, bookings, messages, KYC badges, admin panel) still lives in each visitor's browser; moving it to the server is a larger change.
- Mainnet needs an independent audit, legal review, and the owner deploying from their own wallet.

## Prompt to paste into the new chat

> Continue my project, UBQ Global Marketplace. First read `docs/handoff.md`, `AGENTS.md` and `README.md` in the project. I am a beginner working from my phone, so guide me one short step at a time. We were in the middle of turning on Google sign-in and fixing real email sign-in codes. Do not ask me to paste secrets in chat.


## Update: own email-code sign-in (built after the notes above)

Circle's own email-code step never delivered real codes through Gmail (test emails worked, real codes did not), so sign-in by email now runs on this server:

- `POST /api/email/request` emails a 6-digit code through Gmail SMTP (nodemailer). Only a keyed hash is stored (`email_otps`), codes last 10 minutes, 5 wrong tries lock a code, and each address gets at most 5 codes an hour.
- `POST /api/email/verify` checks the code, then creates a pseudonymous Circle PIN user (`e_` plus a hash of the email) and returns a Circle user token. The existing wallet setup then runs unchanged (the user sets a PIN once).
- `/api/config` reports `emailLogin: "own"` when `SMTP_USER`, `SMTP_PASS` and `APP_ENCRYPTION_KEY` are set; otherwise the old Circle email-code path is used.
- Tests: `bun run test:unit` (26) and `bun run test:email` (14, real database and Circle test environment, dev-mail mode). The real Gmail send is only proven by a live test on the deployed site.
- Vercel settings added: `SMTP_USER`, `SMTP_PASS` (secret), `VITE_GOOGLE_CLIENT_ID` (config). Google app is published; Privacy and Terms pages live at /privacy and /terms.

## Update: sold items, editing and photo upload

- Listing states: active, review (held), reserved (a payment is awaiting confirmation), sold, removed. `settleOrder` moves the listing; schema v5 also marks already-paid items sold.
- `PATCH /api/listings/:id` edits price, wording, category, place and photo until a payment exists. New wording is re-checked for prohibited terms. `GET /api/listings/mine` returns the seller's own listings in every state.
- Photos: the browser shrinks them, `POST /api/uploads/image` checks the real file type (JPEG, PNG or WebP, max 700 KB) and stores them in the database; `GET /api/images/:id` serves them with a locked-down policy.
- Tests: `bun run test:unit` (29), `bun run test:listings` (24).

## Update: faucet and wallet connection

- Circle's faucet API (`/v1/faucet/drips`) needs a mainnet-upgraded account, so a test key gets 403. The app uses the public faucet at faucet.circle.com instead: `FaucetModal` copies the address, opens the faucet and polls the balance. It shows only on testnets.
- Wallet sign-in uses wagmi's EIP-6963 discovery (each installed wallet appears by name) through `WalletSection`; ConnectKit was removed to make the page lighter. Optional `VITE_WALLETCONNECT_PROJECT_ID` adds a WalletConnect option. Wrong-network and rejected-request cases have plain-language messages (`walletErrors.ts`). Real wallets (MetaMask, Tabby) could not be tested in the build sandbox; the first live test on a phone and a desktop is the proof.

## Update: UbqMarketplace wired in, phase 1 (onchain proofs)

- Contract: Arc Testnet 0x0e9fa5ee5bcd8948fd984e4bf950cc3b6d534635 (see AGENTS.md). Server default lives in `server/sec/proofs.ts`; env `MARKETPLACE_ADDRESS` overrides it.
- Server: `server/sec/proofs.ts` (fingerprint rules, pinned by a test), `marketplaceChain.ts` (reads the contract), `chainRoutes.ts` (`/api/chain/seller/:address`, `/api/chain/listings/:id/prepare` and `/confirm`). The wallet service allows only registerSeller, updateProfile and anchorListing on the contract.
- Client: `AnchorModal` (seller adds a proof), `SellerBadge` (onchain seller record), proof chips on listings.
- Tests: `bun test server tests` (41), `bun run tests/chain-live.ts` (19, runs against a local fork of the real deployed contract), plus the earlier live suites.
- Not done yet: phase 2 (purchases through the contract's escrow with server reads of order state) and phase 3 (disputes with admin resolution in the staff console, goods reviews anchored onchain). Direct USDC purchases are unchanged.

## Update: phase 2 (escrow purchases through the contract)

- A listing with a current onchain proof is bought through `UbqMarketplace`: the buyer approves USDC, then `fundOrder` holds it. The server reads the contract (`server/sec/escrow.ts`, `marketplaceChain.ts`) and mirrors order state; the browser's word is never used.
- Order states: `escrow_pending`, `escrowed` (held), `disputed`, `verified` (seller paid), `refunded`. The shelf follows: held keeps the item reserved, paid marks it sold, refunded puts it back on sale.
- Switch: env `ESCROW_MODE` = `off` | `optional` (default) | `required`. Listings without a proof still use the old direct payment under `optional`.
- UI: `BuyModal` (two steps), `OrderActions` (confirm delivery, refund, collect after the waiting period), `EarningsCard` (withdraw). The wallet service allowlist gained fundOrder, confirmDelivery, refundBuyer, collectAfterTimeout, claim and USDC approvals to the marketplace.
- Tests: `bun run tests/escrow-live.ts` (30 checks on a fork of the real contract, with USDC swapped for a test token), plus the earlier suites.
- Phase 3 still open: disputes (open and admin ruling in the staff console) and goods reviews anchored onchain. Until then a buyer who needs a dispute has no button for it; the seller can refund or the buyer can wait out the timeouts.

## Update: phase 3 (disputes and onchain reviews)

- Disputes: either side adds written evidence (`dispute_notes`) and opens the dispute onchain (`openDispute`). The staff console has a **Disputes** tab: staff read both sides, write a reason, the server stores it and its fingerprint (`dispute_rulings`), and the contract admin wallet signs `resolveDispute`. The ruling only counts as confirmed once the fingerprint onchain matches the written reason. Buyers can reclaim after the dispute window if the admin stays silent.
- Reviews: after a completed order (not after a timeout reclaim) the buyer writes a review, signs `anchorReview` (fingerprint plus rating), and the server publishes it only after reading the same fingerprint from the contract. Public: `/api/chain/reviews/:seller` and `/api/chain/reviews/:id/verify`. Staff can hide text (`reviews.moderate`); the onchain fingerprint stays.
- The contract admin wallet is read from the contract (`admin()`). Only that wallet can send a ruling; other staff can read and prepare.
- Code: `server/sec/orderExtras.ts`, `escrow.ts`, staff routes in `staffRoutes.ts`; UI `DisputeModal`, `ReviewModal`, `SellerReviews`, `src/security/StaffDisputes.tsx`.
- Tests: `bun run tests/dispute-live.ts` (45 checks on a fork of the real contract).
- Still open: independent audit, two-person admin approval, legal review, identity checks, mainnet.

## Update: verification, proof nudges and notifications

- The marketplace contract is **verified on the Arc Testnet explorer** (source readable next to the contract).
- New listings now open the onchain-proof window straight away. Editing a listing that had a proof offers to update it. The marketplace has an "Only listings with onchain proof" toggle.
- In-app notifications (bell in the top bar): order paid, payment held, dispute opened, money released, refund ready, new review. Table `notifications`, routes `/api/notifications`, code `server/sec/notify.ts`, hooks in `escrow.ts`, `payRoutes.ts`, `orderExtras.ts`. Email notifications are not built: the app does not store emails.
- Integration check record: 52 fork checks on the deployed contract (`tests/marketplace-integration.fork.ts`).

## Update: opt-in order emails

- Security page, **Email me about my orders**: the user enters an address, confirms it with a 6-digit code, and then gets a short email for each in-app notification (paid order, dispute, release, refund, review), up to 10 a day. The address is stored encrypted (AES-256-GCM, key `APP_ENCRYPTION_KEY`) in `notification_emails`, can be deleted by the user, and every email carries a signed one-tap stop link (`/api/unsubscribe?t=`).
- Sends through the same Gmail SMTP as sign-in codes (`SMTP_USER`, `SMTP_PASS`). Optional `PUBLIC_SITE_URL` sets the link base (default: the live Vercel address).
- Code: `server/sec/notifyEmail.ts`, `mailer.ts`, hook in `notify.ts`, UI `src/security/EmailAlerts.tsx`. Tests: `bun run tests/notify-email-live.ts` (22 checks) and `server/sec/notifyEmail.test.ts`.
- Privacy notice updated to say what is stored.

## Update: dashboard and preferences

- **My dashboard** (account menu): totals for buying and selling, full order history with filters and search, and an order detail window with a timeline and a receipt (copy, print, explorer links, contract link). Escrow actions (confirm delivery, dispute, refund, review) work inside the detail window.
- **Preferences** saved on the server (`user_prefs`): price currency, country, starting category, and which email groups (orders, disputes, refunds, reviews) to receive. Applied automatically at sign-in (`src/components/PrefsSync.tsx`); email groups are enforced in `notifyEmail.ts`. The bell always shows everything.
- Code: `server/sec/dashboard.ts` (routes `/api/me/dashboard`, `/api/me/prefs`), `src/pages/Dashboard.tsx`, `src/components/OrderDetail.tsx`. Tests: `bun run tests/dashboard-live.ts` (13 checks) and `server/sec/dashboard.test.ts`.

## Update: sign-in email shown to its owner

- After a correct emailed code, the server returns a short-lived signed ticket (`server/sec/signinEmail.ts`). `/wallet/session` stores the verified email, encrypted, on the user row (`sign_in_email_enc`, `login_kind`). `/me` returns it to the owner only. Shown in the account menu, the dashboard and the Security page (`src/components/SignInInfo.tsx`). Google users see "Signed in with Google" (their email is held by Google and Circle). Wallet users see no email.
- Included in the data export, cleared by the profile anonymise action, and described in the Privacy Notice.
- Accounts that signed in before this change show the email after their next emailed-code sign-in.
- Tests: `bun run tests/signin-email-live.ts` (9 checks) and `server/sec/signinEmail.test.ts` (6).

## Update: dark mode

- Light and dark colour tokens live in `src/index.css` (`html[data-theme='dark']`). A small script in `index.html` picks the saved or device theme before paint. `src/lib/theme.ts` holds the shared choice (Match my device / Light / Dark, kept in this browser as `ubq_theme`). The top-bar button is `src/components/ThemeToggle.tsx`; the dashboard preferences also have an Appearance setting.
- Warning, info and error text colours use tokens (`--warn-ink`, `--info-ink`, `--danger-ink`) instead of fixed hex values.
- Tests: `server/sec/theme.test.ts` checks the choice rules and the reading contrast (WCAG AA 4.5:1) of the dark colours straight from the stylesheet.

## Update: wallet page (phase 1 of send, receive and withdraw)

- **My wallet** (account menu, `src/pages/WalletPage.tsx`): balance, free test USDC button on testnet, marketplace earnings card, **Receive** with a QR code and the wallet address, and a history of money in and out.
- History is read from the public Arc explorer (`server/sec/funds.ts`, `GET /api/funds/history`). Other sides are named when they are a platform shop or the marketplace contract. Transfers under 0.01 USDC are flagged as very small (a common address-poisoning trick).
- Incoming money creates bell alerts without any timer: `syncIncoming` runs when the bell loads, at most every 2 minutes per user; the first check only sets a starting point (`wallet_sync` table).
- New package: `qrcode` (QR images, drawn dark on white in every theme).
- Not built yet: **Send** to platform users (phase 2) and **Withdraw** to outside addresses with safeguards (phase 3). No new contract is needed.
- Tests: `server/sec/funds.test.ts` (7) and `tests/funds-live.ts` (7).

## Current figures (9 December 2026)

Read live from the Arc Testnet explorer and the database. Re-read them before quoting.

**Contracts: 1 deployed.** UbqMarketplace at 0x0e9fa5ee5bcd8948fd984e4bf950cc3b6d534635, verified on the explorer. `ServiceEscrow.sol` is in the project but was never deployed. USDC is Circle's contract, not ours.

**Onchain activity on UbqMarketplace (1 to 8 December 2026):**
- 69 transactions to the contract, from 6 distinct wallets
- 5 sellers registered (5 soulbound badges)
- 21 listing fingerprints anchored
- 16 orders funded into escrow, 13 delivered and completed, 3 refunded
- 3 disputes opened, 3 rulings with a reason fingerprint
- 7 withdrawals of earnings (claims)
- 1 review anchored

**Marketplace data (includes the owner's own test accounts):** 23 accounts, 3 shops, 10 active listings (35 in total counting sold and hidden), 21 listings carrying an onchain proof, 34 orders, 25 completed, 1 published review.

**Tests:** 112 contract tests, 52 fork integration checks on the deployed contract, 73 app unit tests, and about 253 live checks across 11 suites (`bun run test:security`, `test:listings`, `test:chain`, `test:escrow`, `test:disputes`, and the others in package.json). Not independently audited.
