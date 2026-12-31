# How recipe imports work

An import holds what the post, video, page or photo really says, and nothing else.

## The order

1. **A recipe website's own data** is taken over as it is, without AI. Amounts that are missing from the data are read from the page.
2. **A caption or description** is read by the AI, when it could hold a recipe. A caption that only names a dish isn't sent at all.
3. **A linked recipe page** is used when it's about the same dish.
4. **The video itself** is watched when the text has no recipe or leaves steps out. That takes a Gemini key. The description's amounts and exact lines stay, and the video adds the steps.
5. **Otherwise there is no recipe.** The app says why, and asks for the clip or the text.

## The rules

- **The AI copies and never fills in.** For each ingredient and step it gives the exact words of the source, and it's told to leave out what isn't there.
- **The code checks it.** `server/social/recipeReader.ts` looks up each quote in the source. A line that isn't there is removed, an amount that differs is corrected, and a translated line is put back in the source's language. It doesn't rely on what the AI says about its own confidence.
- **Unknown stays unknown.** Times, servings and amounts that the source doesn't give stay empty, and the app lists them under "The original doesn't say".
- **Clips, photos and videos have no text to check against.** So the AI first writes down everything that is said, written and shown, with times. A second question copies the recipe from those notes, and the code checks it against them. Keep it at two questions: asked for both at once, the AI shortened its notes and lost most of the steps. This is weaker than a check against real text, so the app says that the recipe comes from a video.
- **Only whole recipes from text are saved for the next person.** When you change how recipes are read, raise `READER_VERSION` in `server/social/cache.ts`, so that older results are read again.

The tests in `tests/import.test.mjs` hold made-up AI answers with invented steps, amounts and times. They have to keep passing.

## The models

`MODELS` in `server/aiProviders.ts` starts with Gemini's light model. In tests with real links on December 31, 2026 it read a 13-minute video in about 20 seconds, while the bigger ones were too busy or took over a minute. The code checks every line anyway. When you swap a model, try real links again: a long video with talking, a silent one, and one in Arabic.
