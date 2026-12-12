<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Linting

The `lint` script runs Oxlint with the rules in `oxlint.config.ts`.
Run it after changing code and fix each finding in the code: do not disable a
rule, add an ignore or add a cast. Fix type errors first.

Common findings:

- Unhandled promise: `await` it, return it or give it a `.catch()`. Use `void`
  only when a failure needs no handling.
- `as` cast: check the value instead.
- `sort()` or `reverse()`: use `toSorted()` or `toReversed()`.
- Impure render: read the clock, random values and refs in an effect or a
  handler.
- Component defined inside a component: move it to module level.
- File over 600 lines: move a component, hook or helper into its own file.

## SEN Wallet architecture

- The wallet UI is the original single HTML page (`src/server/sen/page.html`) served by `src/routes/index.tsx`; keep it as-is unless asked, since it was migrated verbatim.
- The ledger is one JSON document in `public.sen_ledger` (row 1), saved through `sen_save` with a version check; every change goes through `mutate()` in `app.server.js`. Why: keeps the original single-process, all-or-nothing ledger semantics without a long-running server.
- Background work (deposits, withdrawals, rewards, wallet collection) runs from `/api/public/tick`, called every minute by a managed schedule; a lease in the ledger prevents overlapping ticks.
- A withdrawal's signed transaction is saved to the ledger before it is broadcast. Why: a retry must never pay twice.
- The app keeps its own email/password accounts and cookie sessions instead of Cloud auth. Why: migrated users keep their existing passwords.
- Ledger setting changes must preserve the versioned save contract, and referral tests exercise `actions.buyShares` against the core ledger. Why: UI copy alone must not diverge from actual credits.
- Account deletion is validated in `accounts.js` and authenticated in the admin API; require empty ledger/on-chain balances, resolved pending work and no unpaid fixed SWC rights. Why: deleting a custodial account must not lose funds or break transfers.
- SWC listing-date snapshots and daily vesting live in `vesting.js` inside the versioned ledger, run before API mutations and in the reward tick; use integer-unit cumulative entitlements over 12 calendar months. Why: post-listing purchases cannot change rights, and retries cannot double-pay.
- Fixed public whitepaper/roadmap pages use `documents.server.js` and expose only whitelisted project settings. Why: public project information must never include the private ledger.

- Shortlink reward tokens are secret final URLs exposed only in System task settings; `/reward` claims require the wallet session and a started task. Why: a URL visit must not reward an anonymous caller or disclose all task destinations.
- App identity claims live in the versioned ledger, hashed per task/field/normalized identity; approval keeps reservations and rejection releases them. Why: concurrent submissions must never pay the same task identity twice.
- Gate new transfers and deposit credits by USDT or the saved SWC contract; verify token decimals and activation block, preserve already signed transfers. Why: closed coins and historical SWC transfers must not create new credits.
- Public documents reuse the existing SEN logo and landing palette; all fixed application copy is English with System wording. Why: global users need consistent branding and language.
- Calculate APY from the last 365 closed UTC days and retain up to 365 daily pool records. Why: Wallet and SuperNode must share one trailing average.
