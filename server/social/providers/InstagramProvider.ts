import type {
  ExtractionContext,
  NormalizedSocialPost,
  SocialExtractionResult,
  SocialMediaProvider,
} from "../types";
import { CompositeMediaResolver } from "../resolvers/MediaResolver";
import { GeminiRecipeExtractor } from "../geminiExtractor";
import { generateSmartRecipeTitle, isGenericRecipeTitle } from "../../../utils/recipeTitleGenerator";

function hasSubstantiveCaption(caption: string): boolean {
  if (!caption || caption.trim().length < 85) return false;
  const lower = caption.toLowerCase();
  const hasUnits =
    /\b(?:\d+\s*(?:g|kg|ml|l|oz|lb|lbs|tbsp|tsp|cup|cups|clove|cloves|can|cans|pkg|packet|gram|grams|teaspoon|tablespoon|cucharada|taza|gramos|el|tl|prise)|\d+\/\d+)\b/i.test(
      lower
    );
  const hasKeywords = [
    "ingredient",
    "instruction",
    "method",
    "recipe",
    "steps",
    "directions",
    "ingrédients",
    "zutaten",
    "ingredientes",
    "ingredienti",
    "bake",
    "simmer",
    "whisk",
    "blend",
  ].some((kw) => lower.includes(kw));
  return hasUnits || (caption.trim().length > 160 && hasKeywords);
}

export class InstagramProvider implements SocialMediaProvider {
  platform = "instagram" as const;
  private resolver = new CompositeMediaResolver();

  canHandle(url: string): boolean {
    if (!url) return false;
    try {
      const parsed = new URL(url.trim());
      const host = parsed.hostname.toLowerCase();
      return host === "instagram.com" || host === "www.instagram.com" || host === "instagr.am";
    } catch {
      return false;
    }
  }

  async normalize(url: string): Promise<NormalizedSocialPost> {
    const trimmed = url.trim();
    let postId = "";

    try {
      const parsed = new URL(trimmed);
      const match = parsed.pathname.match(/\/(?:reel|p|reels)\/([A-Za-z0-9_-]+)/);
      if (match) {
        postId = match[1];
      }
    } catch {
      const match = trimmed.match(/\/(?:reel|p|reels)\/([A-Za-z0-9_-]+)/);
      if (match) postId = match[1];
    }

    if (!postId || postId.length < 5) {
      throw new Error(`Unable to extract valid Instagram post/reel shortcode from URL: ${url}`);
    }

    const canonicalUrl = `https://www.instagram.com/reel/${postId}/`;
    const sourceKey = `instagram:${postId}`;

    return {
      platform: "instagram",
      sourceId: postId,
      sourceKey,
      originalUrl: trimmed,
      canonicalUrl,
    };
  }

  async extract(post: NormalizedSocialPost, ctx: ExtractionContext): Promise<SocialExtractionResult> {
    const { canonicalUrl, sourceId, sourceKey } = post;

    // 1. Resolve media & metadata via CompositeMediaResolver (python_resolver + DirectEmbed + WebRecipeRecovery)
    const resolved = await this.resolver.resolve({
      url: canonicalUrl,
      platform: "instagram",
      cookie: ctx.instagramCookie,
      env: ctx.env,
    });

    const caption = resolved?.caption || resolved?.description || "";
    const creator = resolved?.creator || undefined;
    const title = resolved?.title || (caption ? caption.slice(0, 80) : "Instagram Recipe");
    const thumbnailUrl = resolved?.thumbnailUrl;

    // 2. Stage A: Rich Caption Text Extraction
    if (hasSubstantiveCaption(caption)) {
      console.log(`[InstagramProvider] Found detailed recipe caption for ${sourceKey}, using text extraction`);
      const res = await GeminiRecipeExtractor.extractFromTextOnly(
        caption,
        title,
        canonicalUrl,
        "Instagram",
        ctx.apiKey,
        thumbnailUrl
      );
      if (res.hasRecipe && res.recipe) {
        let recipeTitle = res.recipe.name || title;
        if (!recipeTitle || isGenericRecipeTitle(recipeTitle)) {
          recipeTitle = generateSmartRecipeTitle({
            title: res.recipe.name,
            externalTitle: title,
            ingredients: res.recipe.ingredients,
            cookware: res.recipe.cookware,
            tags: res.recipe.tags,
            category: res.recipe.category,
            instructions: res.recipe.instructions,
          });
        }
        res.recipe.name = recipeTitle;
        if (thumbnailUrl && !res.recipe.image) {
          res.recipe.image = thumbnailUrl;
        }

        return {
          platform: "instagram",
          sourceId,
          sourceUrl: canonicalUrl,
          sourceKey,
          title: recipeTitle,
          creator,
          hasRecipe: true,
          recipe: res.recipe,
          confidence: res.confidence,
          evidenceSummary: res.evidenceSummary,
          missingDetails: res.missingDetails,
          extractionMethod: "caption_text_gemini",
          cached: false,
          model: res.modelUsed,
          thumbnailUrl: thumbnailUrl || res.thumbnailUrl,
          image: thumbnailUrl || res.image,
        };
      }
    }

    // 3. Stage B: Original Recipe Website Discovery (explicit link or verified creator blog Schema.org recipe)
    if (
      resolved?.recipeWebsiteData &&
      (resolved.recipeWebsiteData.ingredients?.length || resolved.recipeWebsiteData.pageText)
    ) {
      console.log(
        `[InstagramProvider] Discovered linked recipe website (${resolved.recipeWebsiteUrl}) for ${sourceKey}`
      );
      const schemaData = resolved.recipeWebsiteData;
      const textContext = schemaData.ingredients?.length
        ? `Recipe Name: ${schemaData.name || title}\nCreator: ${creator || ""}\nInstagram Caption: ${caption}\nWebsite Description: ${schemaData.description || ""}\nIngredients:\n${schemaData.ingredients.join("\n")}\nInstructions:\n${(schemaData.instructions || []).map((s: any) => `${s.step || ""}. ${s.text || s}`).join("\n")}`
        : `Recipe Name: ${schemaData.name || title}\nInstagram Caption: ${caption}\nWebpage Content:\n${schemaData.pageText || ""}`;

      const res = await GeminiRecipeExtractor.extractFromTextOnly(
        textContext,
        schemaData.name || title,
        resolved.recipeWebsiteUrl || canonicalUrl,
        "Instagram",
        ctx.apiKey,
        schemaData.image || thumbnailUrl
      );
      if (res.hasRecipe && res.recipe) {
        return {
          platform: "instagram",
          sourceId,
          sourceUrl: canonicalUrl,
          sourceKey,
          title: res.recipe.name || schemaData.name || title,
          creator,
          hasRecipe: true,
          recipe: res.recipe,
          confidence: "high",
          evidenceSummary: `Verified recipe recovered from creator's recipe website (${resolved.recipeWebsiteUrl}).`,
          missingDetails: res.missingDetails,
          extractionMethod: "web_schema_gemini",
          cached: false,
          model: res.modelUsed,
          thumbnailUrl: schemaData.image || thumbnailUrl || res.thumbnailUrl,
          image: schemaData.image || thumbnailUrl || res.image,
        };
      }
    }

    // 4. Stage C: Multimodal Video Buffer Extraction (when video stream was downloaded via yt-dlp or embed)
    if (resolved?.videoBuffer) {
      console.log(`[InstagramProvider] Video buffer resolved for ${sourceKey}, analyzing with Gemini multimodal`);
      const base64 = resolved.videoBuffer.toString("base64");
      const res = await GeminiRecipeExtractor.extractFromVideoBuffer(
        base64,
        resolved.mimeType || "video/mp4",
        caption,
        canonicalUrl,
        "Instagram",
        ctx.apiKey,
        thumbnailUrl
      );

      if (res.hasRecipe && res.recipe) {
        let recipeTitle = res.recipe.name || title;
        if (!recipeTitle || isGenericRecipeTitle(recipeTitle)) {
          recipeTitle = generateSmartRecipeTitle({
            title: res.recipe.name,
            externalTitle: title,
            ingredients: res.recipe.ingredients,
            cookware: res.recipe.cookware,
            tags: res.recipe.tags,
            category: res.recipe.category,
            instructions: res.recipe.instructions,
          });
        }
        res.recipe.name = recipeTitle;
        if (thumbnailUrl && !res.recipe.image) {
          res.recipe.image = thumbnailUrl;
        }

        return {
          platform: "instagram",
          sourceId,
          sourceUrl: canonicalUrl,
          sourceKey,
          title: recipeTitle,
          creator,
          hasRecipe: true,
          recipe: res.recipe,
          confidence: res.confidence,
          evidenceSummary: res.evidenceSummary,
          missingDetails: res.missingDetails,
          extractionMethod: "resolved_video_gemini",
          cached: false,
          model: res.modelUsed,
          thumbnailUrl: thumbnailUrl || res.thumbnailUrl,
          image: thumbnailUrl || res.image,
        };
      }
    }

    // 5. Stage D: Multimodal Visual Frame / Cover Image + Caption Analysis
    const visualFrames = [
      ...(resolved?.keyframesBase64 || []),
      ...(resolved?.coverImageBase64 ? [resolved.coverImageBase64] : []),
    ];
    if (visualFrames.length > 0 && caption.trim().length > 10) {
      console.log(
        `[InstagramProvider] Analyzing ${visualFrames.length} visual frame(s) + caption for ${sourceKey}`
      );
      const res = await GeminiRecipeExtractor.extractFromFramesAndContext(
        visualFrames,
        title,
        creator,
        caption,
        canonicalUrl,
        "Instagram",
        ctx.apiKey,
        thumbnailUrl
      );
      if (res.hasRecipe && res.recipe) {
        let recipeTitle = res.recipe.name || title;
        if (!recipeTitle || isGenericRecipeTitle(recipeTitle)) {
          recipeTitle = generateSmartRecipeTitle({
            title: res.recipe.name,
            externalTitle: title,
            ingredients: res.recipe.ingredients,
            cookware: res.recipe.cookware,
            tags: res.recipe.tags,
            category: res.recipe.category,
            instructions: res.recipe.instructions,
          });
        }
        res.recipe.name = recipeTitle;
        if (thumbnailUrl && !res.recipe.image) {
          res.recipe.image = thumbnailUrl;
        }

        return {
          platform: "instagram",
          sourceId,
          sourceUrl: canonicalUrl,
          sourceKey,
          title: recipeTitle,
          creator,
          hasRecipe: true,
          recipe: res.recipe,
          confidence: res.confidence,
          evidenceSummary: res.evidenceSummary,
          missingDetails: res.missingDetails,
          extractionMethod: "resolved_video_gemini",
          cached: false,
          model: res.modelUsed,
          thumbnailUrl: thumbnailUrl || res.thumbnailUrl,
          image: thumbnailUrl || res.image,
        };
      }
    }

    // 6. Stage E: Post Context Reconstruction Fallback
    console.log(`[InstagramProvider] Attempting context reconstruction for ${sourceKey}`);
    const res = await GeminiRecipeExtractor.reconstructFromContext(
      title,
      creator,
      caption,
      canonicalUrl,
      "Instagram",
      ctx.apiKey,
      thumbnailUrl
    );

    let finalTitle = (res.recipe && res.recipe.name) || title;
    if (res.recipe) {
      if (!finalTitle || isGenericRecipeTitle(finalTitle)) {
        finalTitle = generateSmartRecipeTitle({
          title: res.recipe.name,
          externalTitle: title,
          ingredients: res.recipe.ingredients,
          cookware: res.recipe.cookware,
          tags: res.recipe.tags,
          category: res.recipe.category,
          instructions: res.recipe.instructions,
        });
      }
      res.recipe.name = finalTitle;
      if (thumbnailUrl && !res.recipe.image) {
        res.recipe.image = thumbnailUrl;
      }
    }

    const isAccessRestricted = !res.hasRecipe && !resolved?.videoBuffer;
    const finalRejectionReason = isAccessRestricted
      ? res.rejectionReason ||
        "This Instagram post is private, deleted, or restricted by Instagram's login wall. To import a private or login-gated reel, save the clip and use the 'Upload Clip' tab."
      : res.rejectionReason || "No culinary recipe was detected in this Instagram link.";

    return {
      platform: "instagram",
      sourceId,
      sourceUrl: canonicalUrl,
      sourceKey,
      title: finalTitle,
      creator,
      hasRecipe: res.hasRecipe,
      recipe: res.recipe,
      confidence: res.confidence,
      evidenceSummary: res.evidenceSummary,
      missingDetails: res.missingDetails,
      extractionMethod: "culinary_reconstruction",
      cached: false,
      model: res.modelUsed,
      rejectionReason: finalRejectionReason,
      videoStreamBlocked: isAccessRestricted,
      thumbnailUrl: thumbnailUrl || res.thumbnailUrl,
      image: thumbnailUrl || res.image,
    };
  }
}
