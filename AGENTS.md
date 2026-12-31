# Notes for AI agents working on MyKitchen

A push to `main` puts the site live: Cloudflare builds it and deploys `worker.ts`. Real families use it, so keep these rules.

## Where the server code goes

- **`worker.ts` is the only server.** Every `/api` route lives there, with help from `server/`. It runs on Cloudflare, so no Node modules like `fs`, `path` or `child_process`.
- **`server.ts` only runs it on a computer or in AI Studio's preview.** It hands every `/api` request to `worker.ts`. A route added to `server.ts` works in the preview and is missing on the live site, so never add one there.
- **The preview uses real family data.** Signing in, recipes and photos go to the live site from there (`defaultBackendUrl` in `config.ts`). Only the AI features and imports run on the preview's own server. Don't sign in to a real family to test a delete.
- **The database makes itself.** `worker.ts` adds missing tables and columns on the first request. Change it there, and never drop or rewrite a table. `migrations/schema.sql` deletes everything before it starts: never run it on the live database.

## AI keys

- **Everyone brings their own key.** People save it in Settings, it stays on their device, and it's sent as a header with their own requests. The server never stores or logs it.
- **The site has no key of its own.** Don't read `GEMINI_API_KEY` or any other key from the environment, even when AI Studio provides one. Without a key, a feature answers with the code `no_key` and the app offers to open Settings.
- **Never write a key in the code.** This repository is public.
- The app never calls an AI service from the browser. All calls go through `askAI` in `server/aiProviders.ts`, which has the time limits, retries and plain error messages.

## Recipe imports never guess

[RECIPE_AGENT_RULES.md](RECIPE_AGENT_RULES.md) says how they work. In short: the AI only copies, the code checks every line against the source, and what the source doesn't say stays empty and is listed as missing. Don't add default times, servings or amounts, and don't add a fallback that writes a recipe from a title.

## Files to leave alone

- `bun.lock` is the only lockfile, and Cloudflare installs from it. Add packages with `bun add`, and don't add a `package-lock.json`.
- `wrangler.json` connects the site to its database, photos and sign-in limit.

## Before you finish

Run `npm run lint`, `npm test` and `npm run build`. Fix what fails instead of removing the test.
