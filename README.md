# MyKitchen

A recipe app for the whole kitchen: keep recipes, plan the week, get a shopping list, and cook step by step with timers.

**[Open the app](https://mykitchen.abodybahjat.workers.dev)** and press "Try it with sample recipes". It works without an account.

<p>
  <img src="docs/screenshots/recipes.webp" width="31%" alt="The recipe list on a phone">
  <img src="docs/screenshots/recipe.webp" width="31%" alt="A shakshuka recipe with prep time, servings and ingredients">
  <img src="docs/screenshots/cook-mode.webp" width="31%" alt="Cook mode on step 4, with the timer from step 3 still running">
</p>

## What it does

- **Recipes:** type one in, or paste it as text or JSON. Serving sizes scale every amount. Unsaved typing is kept as a draft.
- **Cook mode:** one step at a time in large text, with the ingredients a tap away. Timers read "1 hour 15 minutes" from the step, keep going when you move on, and ring when they're done.
- **Swipe mode:** swipe through your recipes to decide what's for dinner.
- **Meal planner:** plan breakfast, lunch and dinner for the week, on this device.
- **Shopping list:** add a recipe or the whole week. Amounts of the same ingredient are added up.
- **What can I make?** Pick what you have at home and see which recipes fit.
- **Families:** share recipes with a family through an invite link or a password, and be in more than one family.
- **Share links:** send one recipe to anyone. The link shows the recipe's name and photo.
- **Offline:** the app opens without a connection, and changes to family recipes are sent when it's back.
- **Your data:** export everything to a file and import it again, in Settings.

"Eat Out" (places, group voting) and voice commands are extras you can switch on in Settings.

## How it's built

| Part | What it uses |
| --- | --- |
| App | React 19, TypeScript, Vite, Tailwind CSS |
| On the device | IndexedDB, with a queue for changes made offline, and a service worker written by the build |
| Server | One Cloudflare Worker (`worker.ts`) |
| Storage | Cloudflare D1 for data, R2 for photos |
| Android and iOS | The same app in Capacitor |

```
App.tsx, components/   The screens
services/              Storage, sync, sign-in, timers, backup
utils/                 Amounts, dates, recipe text, shopping list: plain functions, all tested
worker.ts              The server: families, recipes, share links, photos
pwa/sw.js              The offline file. The build adds the list of files to it
migrations/            The database tables, for reference
tests/                 Tests for the app and the server
```

A few decisions behind it:

- **The device comes first.** Every change is saved in IndexedDB, then sent. If sending fails, it waits in a queue.
- **The server checks who owns what.** A family can only change or delete its own recipes, places and photos, and the check is part of the SQL statement itself.
- **Passwords** are stored with PBKDF2 and a salt per family. The device only keeps a sign-in token, and stays signed in when the password changes. Changing it cancels invite links.
- **The Worker makes its own tables** and adds missing columns on the first request, without touching what's there.

## Run it on your computer

You need Node 22 or newer.

```bash
npm install
npm run dev
```

Open http://localhost:3000. The app, the server, and a local database and photo store run together. The local data lives in `.wrangler/` and has nothing to do with the live app.

```bash
npm test        # the app's data layer and the server, against a throwaway database
npm run lint    # type check
npm run build   # the finished app in dist/
```

Cloudflare builds and deploys the `main` branch by itself. The settings are in `wrangler.json`.

## Android and iOS

See [README-ANDROID.md](README-ANDROID.md) for the Android build. In short:

```bash
npm run android:build
```

It installs what's needed, builds the app, copies it into the Android project and makes a debug APK. It needs JDK 17 or newer and the Android SDK.
