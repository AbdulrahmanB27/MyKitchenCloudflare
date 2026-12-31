import type { Recipe } from "../../types";

export type SupportedPlatform = 'youtube' | 'instagram' | 'tiktok' | 'web';

export interface NormalizedSocialPost {
  platform: SupportedPlatform;
  sourceId: string;
  sourceKey: string; // e.g. "youtube:VIDEO_ID", "instagram:POST_ID", "tiktok:VIDEO_ID", "web:HASH"
  originalUrl: string;
  canonicalUrl: string;
}

export type ExtractionMethod =
  | 'd1_cache'
  | 'youtube_direct_gemini'
  | 'caption_text_gemini'
  | 'web_schema_gemini'
  | 'resolved_video_gemini'
  | 'culinary_reconstruction'
  | 'manual_upload';

export interface SocialExtractionResult {
  platform: SupportedPlatform;
  sourceId: string;
  sourceUrl: string;
  sourceKey: string;
  title: string;
  creator?: string;
  hasRecipe: boolean;
  recipe?: Partial<Recipe> | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  evidenceSummary: string;
  missingDetails: string[];
  extractionMethod: ExtractionMethod;
  cached: boolean;
  model: string;
  rejectionReason?: string | null;
  videoStreamBlocked?: boolean;
  thumbnailUrl?: string;
  image?: string;
}

export interface ExtractionContext {
  env?: any;
  apiKey?: string;
  instagramCookie?: string;
  requestId?: string;
}

export interface SocialMediaProvider {
  platform: SupportedPlatform;
  canHandle(url: string): boolean;
  normalize(url: string): Promise<NormalizedSocialPost>;
  extract(post: NormalizedSocialPost, ctx: ExtractionContext): Promise<SocialExtractionResult>;
}

export interface ResolvedMedia {
  platform: SupportedPlatform;
  sourceId: string;
  directVideoUrl?: string;
  audioUrl?: string;
  caption?: string;
  description?: string;
  title?: string;
  creator?: string;
  thumbnailUrl?: string;
  mimeType?: string;
  videoBuffer?: Buffer;
  coverImageBase64?: string;
  keyframesBase64?: string[];
  recipeWebsiteUrl?: string;
  recipeWebsiteData?: {
    url?: string;
    name?: string;
    description?: string;
    author?: string;
    prepTime?: string | number;
    cookTime?: string | number;
    totalTime?: string | number;
    recipeYield?: string | number;
    ingredients?: string[];
    instructions?: any[];
    image?: string;
    pageText?: string;
    isSchemaOrg?: boolean;
  };
  expiresAt?: number;
  resolverUsed: string;
}

export interface MediaResolver {
  name: string;
  canHandle(platform: SupportedPlatform): boolean;
  resolve(input: { url: string; platform: SupportedPlatform; cookie?: string; env?: any }): Promise<ResolvedMedia | null>;
}
