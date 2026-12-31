import { needAccess, noRecipe, toImport } from "../importResult";
import { combine, isComplete, readPage, readText } from "../recipeReader";
import { fetchRecipePage } from "../resolvers/WebRecipeRecovery";
import type { ExtractionContext, ImportResult, NormalizedSocialPost, SocialMediaProvider } from "../types";

function hash(text: string): string {
  let value = 5381;
  for (let i = 0; i < text.length; i++) value = (value * 33) ^ text.charCodeAt(i);
  return (value >>> 0).toString(36);
}

// Any other website. Most recipe sites have the recipe as data, which is taken over as it is and needs no AI.
export class WebRecipeProvider implements SocialMediaProvider {
  readonly platform = "web";

  canHandle(url: string): boolean {
    return /^https?:$/.test(new URL(url).protocol);
  }

  async normalize(url: string): Promise<NormalizedSocialPost> {
    const address = new URL(url);
    for (const name of [...address.searchParams.keys()]) {
      if (/^(utm_\w+|fbclid|gclid|igshid|ref)$/i.test(name)) address.searchParams.delete(name);
    }
    address.hash = "";
    return { platform: "web", sourceId: hash(address.href), sourceKey: `web:${hash(address.href)}`, canonicalUrl: address.href };
  }

  async extract(post: NormalizedSocialPost, { keys }: ExtractionContext): Promise<ImportResult> {
    const { page, status } = await fetchRecipePage(post.canonicalUrl);
    if (!page) {
      return noRecipe(post, status === 404 || status === 410
        ? "There's no page at this link. Check it and try again."
        : "This website didn't let the app read the page. Open it yourself, copy the recipe's text and paste it here.");
    }
    const extra = { thumbnailUrl: page.image, author: page.author };
    const fromData = page.isSchemaOrg ? readPage(page) : null;
    if (isComplete(fromData) || !page.pageText) return toImport(post, fromData!, extra);

    // The page has no data, or only half of it. Its text may have the rest.
    const hasKey = Boolean(keys.gemini || keys.openai || keys.claude);
    if (fromData && !hasKey) return toImport(post, fromData, extra);
    const fromText = await readText(needAccess(keys), { kind: "web page", title: page.name, text: page.pageText });
    return toImport(post, combine(fromData, fromText), extra);
  }
}
