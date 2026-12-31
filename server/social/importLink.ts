import { AIError } from "../aiProviders";
import { recipeCache } from "./cache";
import { SocialPostProvider } from "./providers/SocialPostProvider";
import { WebRecipeProvider } from "./providers/WebRecipeProvider";
import { YouTubeProvider } from "./providers/YouTubeProvider";
import type { ExtractionContext, ImportResult, SocialMediaProvider } from "./types";

const providers: SocialMediaProvider[] = [new YouTubeProvider(), new SocialPostProvider("instagram"), new SocialPostProvider("tiktok"), new WebRecipeProvider()];

// A recipe from a link to a recipe website, a YouTube video, or an Instagram or TikTok post
export async function importLink(link: string, context: ExtractionContext): Promise<ImportResult> {
  const url = URL.canParse(link.trim()) ? link.trim() : `https://${link.trim()}`;
  const provider = URL.canParse(url) && new URL(url).hostname.includes(".") ? providers.find(each => each.canHandle(url)) : undefined;
  if (!provider) throw new AIError("other", "That isn't a web address the app can read.");

  const post = await provider.normalize(url);
  const saved = await recipeCache.get(context.env?.DB, post.sourceKey);
  if (saved) return saved;
  const result = await provider.extract(post, context);
  await recipeCache.set(context.env?.DB, post, result);
  return result;
}
