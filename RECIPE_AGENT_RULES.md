# How recipe imports work

An import holds what the post, video, page or photo really says, and nothing else.

## The order

1. **A recipe website's own data** is taken over as it is, without AI. Amounts that are missing from the data are read from the page.
2. **A caption or description** is read by the AI, when it could hold a recipe. A caption that only names a dish isn't sent at all.
3. **A linked recipe page** is used when it's about the same dish.
4. **The video itself** is watched when the text has no recipe or leaves steps out. That takes a Gemini key.
5. **Otherwise there is no recipe.** The app says why, and asks for the clip or the text.

## The rules

- **The AI copies and never fills in.** For each ingredient and step it gives the exact words of the source, and it's told to leave out what isn't there.
- **The code checks it.** `server/social/recipeReader.ts` looks up each quote in the source. A line that isn't there is removed, an amount that differs is corrected, and a translated line is put back in the source's language. It doesn't rely on what the AI says about its own confidence.
- **Unknown stays unknown.** Times, servings and amounts that the source doesn't give stay empty, and the app lists them under "The original doesn't say".
- **Clips, photos and videos have no text to check against.** So the AI first writes down what is said and shown, with times, and the recipe is checked against that. This is weaker than a check against real text, so the app says that the recipe comes from a video.
- **Only whole recipes from text are saved for the next person.** When you change how recipes are read, raise `READER_VERSION` in `server/social/cache.ts`, so that older results are read again.

The tests in `tests/import.test.mjs` hold made-up AI answers with invented steps, amounts and times. They have to keep passing.
