import type { Recipe } from "../../types";
import type { AIKeys } from "../aiProviders";
import type { Basis, Evidence } from "./recipeReader";

export type SupportedPlatform = "youtube" | "instagram" | "tiktok" | "web";

export interface NormalizedSocialPost {
  platform: SupportedPlatform;
  sourceId: string;
  sourceKey: string; // e.g. "youtube:VIDEO_ID", "instagram:POST_ID", "web:HASH"
  canonicalUrl: string;
}

// What the app gets back, for links as well as for clips, photos and pasted text
export interface ImportResult {
  hasRecipe: boolean;
  recipe: Partial<Recipe> | null;
  basis?: Basis; // What the recipe was copied from. A page or text was checked word for word.
  missingDetails: string[]; // What the source doesn't say
  leftOut: number; // Lines the AI added that weren't in the source
  evidence: Record<string, Evidence>; // Where each ingredient and step stands in the source, by ID
  rejectionReason?: string; // Why there's no recipe, and what to do instead
  needsClip?: boolean; // The recipe may be in the video, which the server couldn't watch
  thumbnailUrl?: string;
  detectedSource?: string; // "Instagram"
  sourceUrl?: string;
  cached?: boolean;
}

export interface ExtractionContext {
  env?: any;
  keys: AIKeys; // The person's own
  instagramCookie?: string;
}

export interface SocialMediaProvider {
  platform: SupportedPlatform;
  canHandle(url: string): boolean;
  normalize(url: string): Promise<NormalizedSocialPost>;
  extract(post: NormalizedSocialPost, ctx: ExtractionContext): Promise<ImportResult>;
}

export interface ResolvedMedia {
  caption: string;
  title?: string;
  creator?: string;
  thumbnailUrl?: string;
  mimeType?: string;
  videoBase64?: string;
  keyframesBase64?: string[];
}

export interface MediaResolver {
  name: string;
  resolve(input: { url: string; platform: SupportedPlatform; cookie?: string }): Promise<ResolvedMedia | null>;
}
