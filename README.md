# CONNECT

CONNECT is a campus social app built with Next.js, React, TypeScript, and Supabase. The app is configured for a static export and can be deployed to Netlify.

## Local development

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env.local` and set the Supabase project URL and publishable key.
3. Start the development server: `npm run dev` (usually http://localhost:3000).
4. Create a production export: `npm run build`. The exported site is written to `out/`.

Never commit `.env.local` or any private keys. The Supabase publishable key is intended for browser use; Backblaze credentials must remain server-side in Supabase Edge Function secrets.

## Backblaze B2 media storage

User-uploaded media is stored in a **private** Backblaze B2 bucket. The browser asks the Supabase `media-storage` Edge Function for short-lived signed upload/download URLs; B2 application credentials are not sent to the browser.

### Supabase Edge Function secrets

In the Supabase project, open **Edge Functions → Secrets** and configure these values for `media-storage`:

| Secret | Value |
| --- | --- |
| `B2_BUCKET_NAME` | The private B2 bucket name |
| `B2_S3_ENDPOINT` | The bucket's S3 endpoint, for example `https://s3.us-east-005.backblazeb2.com` |
| `B2_REGION` | The region from the endpoint, for example `us-east-005` |
| `B2_KEY_ID` | The B2 application key ID |
| `B2_APPLICATION_KEY` | The matching B2 application key |

Create a bucket-scoped B2 application key with the read/write permissions needed by this app. Do not add these credentials to Netlify environment variables, `.env.local`, or any committed file.

Deploy the function after changes with:

```sh
npx supabase functions deploy media-storage
```

### Database policy

The B2 story URL policy is recorded in `supabase/migrations/20261204000500_b2_story_policy.sql`. It has already been applied to the connected production database through the Supabase SQL Editor. Keep the migration in the repository for source control. Do not run `supabase db push` against this project until its existing migration history has been reconciled; the current database contains migrations applied outside the CLI.

### B2 CORS

Keep the bucket private. In the B2 bucket's CORS rules, allow the deployed app origin (currently `https://connect-app-version.netlify.app`) for the S3 Compatible API. If the production domain changes, update the allowed origin to match it exactly, including `https://` and without a trailing slash.

## Netlify deployment

The root `netlify.toml` sets the build command to `npm run build`, the publish directory to `out`, and `NEXT_PUBLIC_MEDIA_STORAGE_MODE=b2` for the build.

For a Git-connected Netlify site, configure these build environment variables in Netlify:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

Do not configure B2 secrets in Netlify. For a manual Netlify Drop deployment, run `npm run build` locally and deploy the generated `out/` directory. A manual Drop deployment does not automatically update from GitHub; connect the site to the repository to enable automatic deploys on pushes.
