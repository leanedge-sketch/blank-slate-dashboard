# Run LeanChem Connect on Lovable Cloud with demo data

## Goal
The app opens straight into a working demo (no secrets to set by hand), backed by Lovable Cloud, with realistic sample data, and every logistics page tested end to end.

## Steps
1. Turn on Lovable Cloud for this project (one approval card will appear for you to accept). This gives the app its own database and connection keys automatically — no Secrets setup needed.
2. Point the app's data connection at Lovable Cloud instead of the external project, and remove the "Supabase not configured" banners and the endless "Connecting to Supabase…" screen.
3. Keep demo sign-in on by default (Alex Morgan, Project Manager, LeanChem) so stakeholders land on the dashboard. Keep the "remove before production" reminder.
4. Create the tables the logistics pages need, using the repository's existing scripts as the source of truth: stock movements ledger (purchase, sold, sample/damage, inter-company transfer quantities, paired transfer link), stock balance views, and the inter-company transfer function.
5. Load demo data: a handful of chemical products, both hub locations (e.g. Addis Ababa, Nairobi), and ~3 months of purchases, sales, samples/damages and paired transfers so balances and charts look real.
6. Add a small "Demo status" card on the Dashboard showing: database connected, demo sign-in on, and anything still waiting on you (e.g. real sign-in for production).
7. Test internally in the browser: Dashboard, Profile, Stock Availability (totals match the data), Stock Movements (rows + colored badges), Inter-Company Transfers (invalid input is blocked; a valid transfer saves both legs and balances update).

## Out of scope for this pass
Other modules from the repo (CRM, product management, quotations, import finance) stay as placeholders; they can be ported next on the same database.

## Technical details
- `src/lib/supabase.ts`: use the Cloud client/env; drop the `localhost:8000/public-config` fallback and the bootstrap spinner hang (`supabase-bootstrap.tsx` renders children or an error, never infinite).
- `src/lib/mock-auth.ts`: default `true` unless `VITE_MOCK_AUTH=false`, so it also applies outside DEV.
- Migration ports `docs/0001`, `0002`, `0002b`, `0003`, `0033` (only the stock-related parts), with grants and RLS: demo mode allows read for anon + insert only via the `insert_intercompany_transfer` SECURITY DEFINER RPC.
- Employee check endpoint (`/check-employee-status`) is skipped in demo mode; real RBAC returns when mock auth is turned off.
- The previously exposed external service key should still be rotated in that external project.
