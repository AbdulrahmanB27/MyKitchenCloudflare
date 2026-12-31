import { AIError, chooseAccess, type AIAccess, type AIKeys } from "../aiProviders";
import type { Basis, NoRecipeReason, Reading } from "./recipeReader";
import type { ImportResult, NormalizedSocialPost } from "./types";

export const NO_KEY = "The AI features work with your own key. Add one in Settings, under AI Assistant.";

export function needAccess(keys: AIKeys, needs: "text" | "video" = "text"): AIAccess {
  const access = chooseAccess(keys, needs);
  if (access) return access;
  const hasOther = keys.openai || keys.claude;
  throw new AIError("no_key", needs === "video" && hasOther ? "Only Gemini can watch a video. Add a Gemini key in Settings, or paste the recipe's text." : NO_KEY);
}

const REASONS: Record<NoRecipeReason, Record<Basis, string>> = {
  dish_name_only: {
    page: "This page has no recipe on it.",
    text: "The text names a dish, but it doesn't say how to make it.",
    video: "The video shows a dish, but it doesn't say or show how to make it.",
    photo: "The photo shows a dish, not a written recipe.",
  },
  not_food: { page: "This page isn't about food.", text: "This isn't about food.", video: "This video isn't about food.", photo: "This photo doesn't show food or a recipe." },
  nothing_readable: {
    page: "There's no text on this page that the app can read.",
    text: "There's no recipe in this text.",
    video: "The app couldn't make out a recipe in this video.",
    photo: "The writing in this photo can't be read. Try a sharper one.",
  },
};

export const describeNoRecipe = (reading: Reading) => REASONS[reading.reason ?? "nothing_readable"][reading.basis];

export const SOURCE_NAMES = { youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok", web: "Website" };

// A recipe with its source and picture, ready for the app
export function toImport(post: NormalizedSocialPost, reading: Reading, extra: { thumbnailUrl?: string; author?: string }): ImportResult {
  const { recipe, basis, missingDetails, leftOut, evidence } = reading;
  return {
    hasRecipe: Boolean(recipe),
    recipe: recipe && {
      ...recipe,
      ...(extra.thumbnailUrl ? { image: extra.thumbnailUrl } : {}),
      source: { name: extra.author || (post.platform === "web" ? new URL(post.canonicalUrl).hostname.replace(/^www\./, "") : SOURCE_NAMES[post.platform]), url: post.canonicalUrl, ...(extra.author ? { author: extra.author } : {}) },
    },
    basis, missingDetails, leftOut, evidence,
    ...(recipe ? {} : { rejectionReason: describeNoRecipe(reading) }),
    thumbnailUrl: extra.thumbnailUrl,
    detectedSource: SOURCE_NAMES[post.platform],
    sourceUrl: post.canonicalUrl,
  };
}

export const noRecipe = (post: NormalizedSocialPost, rejectionReason: string, extra: Partial<ImportResult> = {}): ImportResult => ({
  hasRecipe: false, recipe: null, missingDetails: [], leftOut: 0, evidence: {}, rejectionReason, detectedSource: SOURCE_NAMES[post.platform], sourceUrl: post.canonicalUrl, ...extra,
});
