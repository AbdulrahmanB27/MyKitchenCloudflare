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
- **Import:** paste a link to a recipe website, YouTube, Instagram or TikTok, or upload a clip. See "The AI features" below for what needs a key.
- **Cook mode:** one step at a time in large text, with the ingredients a tap away. Timers read "1 hour 15 minutes" from the step, keep going when you move on, and ring when they're done.
- **Swipe mode:** swipe through your recipes to decide what's for dinner.
- **Meal planner:** plan breakfast, lunch and dinner for the week, on this device.
- **Shopping list:** add a recipe or the whole week. Amounts of the same ingredient are added up.
- **What can I make?** Pick what you have at home and see which recipes fit.
- **Families:** share recipes with a family through an invite link or a password, and be in more than one family.
- **Share links:** send one recipe to anyone. The link shows the recipe's name and photo.
- **Translate:** read any recipe in one of 21 languages. The saved recipe stays as it is.
- **Offline:** the app opens without a connection, and changes to family recipes are sent when it's back.
- **Your data:** export everything to a file and import it again, in Settings. On a computer with Chrome or Edge, the app can also save a backup to a folder every day.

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
worker.ts              The server: families, recipes, share links, photos, AI
server/                Reading recipes from links and videos, for the worker and for npm run dev
pwa/sw.js              The offline file. The build adds the list of files to it
migrations/            The database tables, for reference
tests/                 Tests for the app and the server
```

A few decisions behind it:

- **The device comes first.** Every change is saved in IndexedDB, then sent. If sending fails, it waits in a queue.
- **The server checks who owns what.** A family can only change or delete its own recipes, places and photos, and the check is part of the SQL statement itself.
- **Passwords** are stored with PBKDF2 and a salt per family. The device only keeps a sign-in token, and stays signed in when the password changes. Changing it cancels invite links.
- **The Worker makes its own tables** and adds missing columns on the first request, without touching what's there.

## The AI features

They're off until someone adds their own AI key in Settings: importing from captions and videos, reading a fridge photo, meal ideas, and tidying the shopping list. Gemini's free key covers all of them. OpenAI and Claude work too, but can't watch videos.

The key stays on the person's device and is sent along with their own requests. The site has no key of its own, so there is nothing to set up in Cloudflare. Never put a key in the code, because this repository is public.

Imports hold only what the source says. The server checks each ingredient and step against the original words, leaves out what isn't there, and says what's missing. See [RECIPE_AGENT_RULES.md](RECIPE_AGENT_RULES.md).

What works where:

| | Live site (Cloudflare) | `npm run dev` with Python and yt-dlp |
| --- | --- | --- |
| Recipe websites | Yes, most without a key | Yes, most without a key |
| YouTube | Yes, Gemini watches the video | Yes |
| Instagram and TikTok | From the caption, or a recipe website it links to | Also from the video itself |
| Uploaded clips | Up to 20 MB | Up to 20 MB |

## Work on it in Google AI Studio

Import this repository in AI Studio with "Import from GitHub". Its GitHub tab then pulls from and pushes to `main`, and each push goes live. [AGENTS.md](AGENTS.md) tells its agent what to keep in mind. Pull before you start, so both sides have the same code.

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
