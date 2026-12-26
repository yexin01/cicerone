# Accounts and cloud sync with Supabase

Everything here is optional. Without it Cicerone keeps trips in the browser and works as before.

## 1. Create the tables

The four files in `migrations/` are safe to run on an empty project, on a project that already has
the first version's `travels` table with trips in it, and more than once. Back up first all the same
(Dashboard, Database, Backups).

Either with the Supabase CLI:

```sh
npx supabase init          # once; keeps the existing migrations
npx supabase link --project-ref <your project ref>
npx supabase db push
```

Or paste each file, in name order, into the dashboard's SQL editor and run it.

What the migrations do:

- `travels` gains `updated_at` (set by the server), `deleted_at` (a deleted trip leaves a marker so
  other devices remove it too), `schema_version`, `archived`, `client_id`, `share_token` and
  `share_data`. Legacy columns are converted to the types the app uses; rows and their content stay.
- **All earlier policies on `travels` are removed** and replaced by "your own rows only". Add your own
  again afterwards if you had extra ones, knowing that policies add up.
- `get_shared_travel(token)` is the only thing a signed-out visitor can call. It returns the copy that
  was prepared for sharing, for that exact token.
- `traveler_profiles` holds one row per user: the traveler profile.
- One trip may take 5 MB, a profile 1 MB and a whole account 50 MB, so that nobody can fill the
  database. Trips made in the app stay far below that: 30 days with 600 stops take 1 to 2 MB. The
  numbers are at the top of the functions in the last file; the app says so when one is reached.

## 2. Configure sign-in

In the dashboard, under Authentication:

1. **URL Configuration.** Set _Site URL_ to where the app runs (for example `https://trips.example.com`)
   and add redirect URLs for every place it is served from, with a wildcard so sign-in can return to
   the page it started on: `https://trips.example.com/**`, `http://localhost:5173/**`.
2. **Email.** Enabled by default and needs nothing else for the link. The app also offers typing a
   code, which works when the email is opened on another device: add the code to the _Magic Link_ and
   _Confirm signup_ email templates, for example `<p>Or enter this code: {{ .Token }}</p>`.
   Supabase's built-in mail server sends only a few messages an hour, and only to members of your
   Supabase team; set up SMTP for real use. Accounts made with the app's first version have a
   password, which the sign-in dialog still accepts, so they get in without an email.
3. **Providers.** Turn on Google (and, if wanted, Apple or GitHub) under _Sign In / Providers_,
   with the client id and secret from that provider. The app shows a button only for providers that
   are turned on.

## 3. Configure the app

| Variable                   | Value                                                             |
| -------------------------- | ----------------------------------------------------------------- |
| `SUPABASE_URL`             | Project URL, `https://<ref>.supabase.co`                          |
| `SUPABASE_PUBLISHABLE_KEY` | The publishable (or legacy `anon`) key. **Never** the secret key. |
| `AUTH_REQUIRED`            | `true` to require sign-in for what costs money (optional).        |

Both values are sent to the browser; row-level security is what protects the data. The app's content
security policy allows `https://*.supabase.co`. A custom Supabase domain needs adding to
`server/security.ts` and `vercel.json`.

## 4. Check the policies

Run `tests/policies.sql` against the project (SQL editor, or
`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/policies.sql`). It creates two throwaway
users inside a transaction, tries everything one of them should not be able to do, and rolls back. It
ends with "All policy checks passed" or stops at the first failure.

The dashboard's Advisors (Security) should report nothing about these two tables. It will note that
`get_shared_travel` runs with its owner's rights; that is intended.

## What is stored

- Each trip as the app keeps it, **without Google Maps content** (place names, addresses, photos,
  routes and coordinates), which Google's terms do not allow keeping here. It is looked up again when
  the trip is opened.
- A share link's copy also leaves out personal details such as booking references, unless the sender
  chooses to include them.
- The traveler profile, including what the assistant has learned. What the traveler deletes there is
  deleted here and on their other devices; "Delete everything" leaves an emptied profile with the time
  of the deletion (`wipedAt`), so that a device that was offline cannot bring anything back.

"Delete cloud data" in the app removes the user's trips and profile rows. It does not remove the
sign-in itself: delete that under Authentication, Users (which also removes any rows left).

Signing out leaves the trips, conversations and drafts in the browser. "Sign out and clear this
browser" in the account menu removes them there, for a computer that others use, and nothing from the
account.
