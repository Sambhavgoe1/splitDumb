# splitDumb

A free, ad-free, mobile-first group expense ledger built with React, TypeScript, Vite, Tailwind CSS, and Supabase.

## Run locally

1. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` from your Supabase project.
2. Run the SQL in `supabase/schema.sql` in the Supabase SQL editor. For an existing installation, run `supabase/auth-profile-trigger.sql` to persist signup display names and `supabase/group-creation-rpc.sql` to enable atomic group creation.
3. In Supabase Auth, enable Email (magic link) and Google providers. Add the local and deployed app origins to the allowed redirect URLs.
4. Run `npm install`, then `npm run dev`.

Production verification: `npm run build`.

## Included workflows

- Email magic links, Google OAuth, display name, and optional UPI ID.
- Multiple groups, invite links, and placeholder members that can be claimed by matching profile name.
- Expense create, edit, and delete with single or multiple payers; equal, exact, percentage, shares, and itemized splits.
- Itemized bill lines retain assignments, with tax and tip allocated proportionally.
- Live group updates, detailed balances, greedy simplified settlements, UPI payment links, and settlement records.
- Group activity timeline, CSV export of expenses and balances, responsive mobile navigation, and installable web manifest.

The app intentionally does not seed sample data. Until Supabase credentials are configured, it displays setup instructions instead of simulated groups or expenses.