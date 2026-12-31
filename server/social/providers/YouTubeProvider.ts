import type {
  ExtractionContext,
  NormalizedSocialPost,
  SocialExtractionResult,
  SocialMediaProvider,
} from "../types";
import { AIUnavailableError } from "../../aiProviders";
import { GeminiRecipeExtractor } from "../geminiExtractor";
import { CompositeMediaResolver } from "../resolvers/MediaResolver";
import { findRecipeUrlInText, fetchSchemaRecipe } from "../resolvers/WebRecipeRecovery";
import { generateSmartRecipeTitle, isGenericRecipeTitle } from "../../../utils/recipeTitleGenerator";

function hasSubstantiveDescription(desc: string): boolean {
  if (!desc || desc.trim().length < 80) return false;
  const lower = desc.toLowerCase();
  const unitMatches =
    lower.match(
      /\b(?:\d+\s*(?:g|kg|ml|l|oz|lb|lbs|tbsp|tsp|cup|cups|clove|cloves|gram|grams|teaspoon|tablespoon|cucharada|taza|gramos|el|tl|prise)|\d+\/\d+|½|¼|¾|⅓|⅔)\b/gi
    ) || [];
  const hasKeywords = [
    "ingredient",
    "instruction",
    "direction",
    "method",
    "recipe",
    "ingrédients",
    "zutaten",
    "ingredientes",
    "ingredienti",
  ].some((kw) => lower.includes(kw));
  return unitMatches.length >= 2 || (unitMatches.length >= 1 && hasKeywords);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function fetchYouTubePageDescription(watchUrl: string): Promise<{
  title?: string;
  author?: string;
  description?: string;
}> {
  try {
    const res = await fetch(watchUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return {};
    const html = await res.text();

    let description = "";
    let title = "";
    let author = "";

    // 1. Extract attributedDescriptionBodyText from ytInitialData (works even when ytInitialPlayerResponse requires login)
    const attrDescMatch = html.match(
      /"attributedDescriptionBodyText"\s*:\s*\{\s*"content"\s*:\s*"((?:\\.|[^"\\])*)"/
    );
    if (attrDescMatch && attrDescMatch[1]) {
      try {
        description = JSON.parse(`"${attrDescMatch[1]}"`);
      } catch {}
    }

    // 2. Fallback to shortDescription in ytInitialPlayerResponse
    if (!description) {
      const shortDescMatch = html.match(/"shortDescription"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (shortDescMatch && shortDescMatch[1]) {
        try {
          description = JSON.parse(`"${shortDescMatch[1]}"`);
        } catch {}
      }
    }

    // 3. Extract title/author if needed
    const titleMatch = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
    if (titleMatch && titleMatch[1]) {
      title = titleMatch[1].replace(/ - YouTube$/i, "").trim();
    }
    const ownerMatch = html.match(/"ownerChannelName"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (ownerMatch && ownerMatch[1]) {
      try {
        author = JSON.parse(`"${ownerMatch[1]}"`);
      } catch {}
    }

    return { title, author, description };
  } catch {
    return {};
  }
}

export class YouTubeProvider implements SocialMediaProvider {
  platform = "youtube" as const;
  private resolver = new CompositeMediaResolver();

  canHandle(url: string): boolean {
    if (!url) return false;
    try {
      const parsed = new URL(url.trim());
      const host = parsed.hostname.toLowerCase();
      return (
        host === "youtube.com" ||
        host === "www.youtube.com" ||
        host === "m.youtube.com" ||
        host === "music.youtube.com" ||
        host === "youtu.be"
      );
    } catch {
      return false;
    }
  }

  async normalize(url: string): Promise<NormalizedSocialPost> {
    const trimmed = url.trim();
    let videoId = "";

    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();

      if (host === "youtu.be") {
        videoId = parsed.pathname.slice(1).split("/")[0].split("?")[0];
      } else if (parsed.pathname.includes("/shorts/")) {
        const parts = parsed.pathname.split("/shorts/");
        if (parts[1]) {
          videoId = parts[1].split("/")[0].split("?")[0];
        }
      } else if (parsed.pathname.includes("/embed/")) {
        const parts = parsed.pathname.split("/embed/");
        if (parts[1]) {
          videoId = parts[1].split("/")[0].split("?")[0];
        }
      } else {
        videoId = parsed.searchParams.get("v") || "";
      }
    } catch {
      const match = trimmed.match(/(?:shorts\/|v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
      if (match) videoId = match[1];
    }

    videoId = videoId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 11);
    if (!videoId) {
      throw new Error(`Unable to extract YouTube video ID from URL: ${url}`);
    }

    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const sourceKey = `youtube:${videoId}`;

    return {
      platform: "youtube",
      sourceId: videoId,
      sourceKey,
      originalUrl: trimmed,
      canonicalUrl,
    };
  }

  async extract(post: NormalizedSocialPost, ctx: ExtractionContext): Promise<SocialExtractionResult> {
    const { canonicalUrl, sourceId, sourceKey } = post;

    let videoTitle: string | undefined;
    let videoAuthor: string | undefined;
    let videoDescription = "";
    let thumbnailUrl: string | undefined = sourceId
      ? `https://i.ytimg.com/vi/${sourceId}/hqdefault.jpg`
      : undefined;

    // 1. Fetch oEmbed (for fast 404/401/403 check + title/author) and YouTube Watch Page (for full description) in parallel
    const [oembedStatus, pageMeta] = await Promise.all([
      (async () => {
        try {
          const oembedRes = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
            { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(4000) }
          );
          if (oembedRes.status === 404 || oembedRes.status === 401 || oembedRes.status === 403) {
            return { blockedStatus: oembedRes.status };
          }
          if (oembedRes.ok) {
            const oembedData: any = await oembedRes.json();
            return {
              title: typeof oembedData?.title === "string" ? oembedData.title.trim() : undefined,
              author:
                typeof oembedData?.author_name === "string"
                  ? oembedData.author_name.trim()
                  : undefined,
              thumbnailUrl:
                typeof oembedData?.thumbnail_url === "string"
                  ? oembedData.thumbnail_url
                  : undefined,
            };
          }
        } catch {}
        return {};
      })(),
      fetchYouTubePageDescription(canonicalUrl),
    ]);

    if (oembedStatus.blockedStatus) {
      return {
        platform: "youtube",
        sourceId,
        sourceUrl: canonicalUrl,
        sourceKey,
        title: "Unavailable YouTube Video",
        hasRecipe: false,
        recipe: null,
        confidence: "none",
        evidenceSummary: `YouTube reported HTTP ${oembedStatus.blockedStatus} (video is private, deleted, or unavailable).`,
        missingDetails: ["Video stream is private, deleted, or unavailable on YouTube."],
        extractionMethod: "youtube_direct_gemini",
        cached: false,
        model: "none",
        rejectionReason:
          oembedStatus.blockedStatus === 401 || oembedStatus.blockedStatus === 403
            ? "This YouTube video is private or age/embed-restricted and cannot be accessed."
            : "This YouTube video does not exist or has been removed.",
        videoStreamBlocked: true,
      };
    }

    videoTitle = oembedStatus.title || pageMeta.title;
    videoAuthor = oembedStatus.author || pageMeta.author;
    videoDescription = pageMeta.description || "";
    if (oembedStatus.thumbnailUrl) {
      thumbnailUrl = oembedStatus.thumbnailUrl;
    }

    const finalizeRecipeResult = (
      res: any,
      method: "youtube_direct_gemini" | "caption_text_gemini" | "web_schema_gemini" | "culinary_reconstruction"
    ): SocialExtractionResult => {
      const creator =
        (res.recipe && res.recipe.source && res.recipe.source.author) || videoAuthor || undefined;
      let title = (res.recipe && res.recipe.name) || videoTitle || "";
      if (!title || isGenericRecipeTitle(title)) {
        title = generateSmartRecipeTitle({
          title: res.recipe?.name,
          externalTitle: videoTitle,
          ingredients: res.recipe?.ingredients,
          cookware: res.recipe?.cookware,
          tags: res.recipe?.tags,
          category: res.recipe?.category,
          instructions: res.recipe?.instructions,
        });
      }
      if (res.recipe) {
        res.recipe.name = title;
        if (thumbnailUrl && !res.recipe.image) {
          res.recipe.image = thumbnailUrl;
        }
      }

      return {
        platform: "youtube",
        sourceId,
        sourceUrl: canonicalUrl,
        sourceKey,
        title,
        creator,
        hasRecipe: res.hasRecipe,
        recipe: res.recipe,
        confidence: res.confidence,
        evidenceSummary: res.evidenceSummary,
        missingDetails: res.missingDetails,
        extractionMethod: method,
        cached: false,
        model: res.modelUsed,
        rejectionReason: res.rejectionReason,
        thumbnailUrl: thumbnailUrl || res.thumbnailUrl,
        image: thumbnailUrl || res.image,
      };
    };

    // 2. Stage A: If the YouTube description already contains a complete written recipe, extract in ~2.5s via Gemini 3 Flash
    if (hasSubstantiveDescription(videoDescription)) {
      console.log(
        `[YouTubeProvider] Found detailed recipe in YouTube description (${videoDescription.length} chars) for ${sourceKey}`
      );
      try {
        const textRes = await GeminiRecipeExtractor.extractFromTextOnly(
          `Video Title: ${videoTitle || ""}\nCreator: ${videoAuthor || ""}\nDescription:\n${videoDescription}`,
          videoTitle || "YouTube Recipe",
          canonicalUrl,
          "YouTube",
          ctx.apiKey,
          thumbnailUrl
        );
        if (textRes.hasRecipe && textRes.recipe) {
          return finalizeRecipeResult(textRes, "youtube_direct_gemini");
        }
      } catch (err: any) {
        console.warn(`[YouTubeProvider] Description text extraction warning:`, err?.message || err);
      }
    }

    // 3. Stage B: Check if the YouTube description links to the creator's full recipe blog (Schema.org/Recipe)
    const linkedRecipeUrl = findRecipeUrlInText(videoDescription);
    if (linkedRecipeUrl) {
      try {
        const schemaData = await fetchSchemaRecipe(linkedRecipeUrl);
        if (schemaData && schemaData.ingredients?.length) {
          console.log(
            `[YouTubeProvider] Recovered Schema.org recipe from linked blog (${linkedRecipeUrl}) for ${sourceKey}`
          );
          const textContext = `Recipe Name: ${schemaData.name || videoTitle}\nDescription: ${schemaData.description || ""}\nIngredients:\n${schemaData.ingredients.join("\n")}\nInstructions:\n${(schemaData.instructions || []).map((s: any) => `${s.step || ""}. ${s.text || s}`).join("\n")}`;
          const webRes = await GeminiRecipeExtractor.extractFromTextOnly(
            textContext,
            schemaData.name || videoTitle || "YouTube Recipe",
            canonicalUrl,
            "YouTube",
            ctx.apiKey,
            schemaData.image || thumbnailUrl
          );
          if (webRes.hasRecipe && webRes.recipe) {
            return finalizeRecipeResult(webRes, "web_schema_gemini");
          }
        }
      } catch {}
    }

    // 4. Stage C: Direct YouTube URL -> Gemini Video Understanding (bounded to 15s)
    console.log(
      `[YouTubeProvider] Extracting YouTube video/Short directly via Gemini video understanding: ${canonicalUrl}`
    );
    try {
      const res = await withTimeout(
        GeminiRecipeExtractor.extractFromYouTubeDirect(
          canonicalUrl,
          ctx.apiKey,
          videoTitle,
          thumbnailUrl,
          videoDescription,
          videoAuthor
        ),
        15000
      );
      if (res.hasRecipe && res.recipe) {
        return finalizeRecipeResult(res, "youtube_direct_gemini");
      }
    } catch (err: any) {
      if (err instanceof AIUnavailableError) throw err;
      console.warn(
        `[YouTubeProvider] Direct Gemini video understanding fell back (${err?.message || err}); resolving video stream & transcripts via yt-dlp`
      );
    }

    // 5. Stage D: Resolve YouTube video buffer + auto-subtitles via CompositeMediaResolver (yt-dlp + FFmpeg)
    try {
      const resolved = await this.resolver.resolve({
        url: canonicalUrl,
        platform: "youtube",
      });
      if (resolved) {
        if (resolved.caption && resolved.caption.length > videoDescription.length) {
          videoDescription = resolved.caption;
        }
        if (!videoTitle && resolved.title) videoTitle = resolved.title;
        if (!videoAuthor && resolved.creator) videoAuthor = resolved.creator;

        if (resolved.videoBuffer) {
          const b64 = resolved.videoBuffer.toString("base64");
          const bufRes = await GeminiRecipeExtractor.extractFromVideoBuffer(
            b64,
            resolved.mimeType || "video/mp4",
            `Video Title: ${videoTitle || ""}\nCreator: ${videoAuthor || ""}\n${videoDescription}`,
            canonicalUrl,
            "YouTube",
            ctx.apiKey,
            thumbnailUrl
          );
          if (bufRes.hasRecipe && bufRes.recipe) {
            return finalizeRecipeResult(bufRes, "resolved_video_gemini" as any);
          }
        } else if (hasSubstantiveDescription(videoDescription)) {
          const subRes = await GeminiRecipeExtractor.extractFromTextOnly(
            `Video Title: ${videoTitle || ""}\nCreator: ${videoAuthor || ""}\nDescription & Transcript:\n${videoDescription}`,
            videoTitle || "YouTube Recipe",
            canonicalUrl,
            "YouTube",
            ctx.apiKey,
            thumbnailUrl
          );
          if (subRes.hasRecipe && subRes.recipe) {
            return finalizeRecipeResult(subRes, "caption_text_gemini");
          }
        }
      }
    } catch (resErr: any) {
      console.warn(`[YouTubeProvider] yt-dlp video/subtitle resolution warning:`, resErr?.message || resErr);
    }

    // 6. Stage E: Thumbnail Frame + Title/Description Multimodal Analysis via Gemini 3.8 Flash
    if (thumbnailUrl && (videoTitle || videoDescription)) {
      try {
        const thumbRes = await fetch(thumbnailUrl, { signal: AbortSignal.timeout(3500) });
        if (thumbRes.ok) {
          const thumbB64 = btoa(Array.from(new Uint8Array(await thumbRes.arrayBuffer()), (byte) => String.fromCharCode(byte)).join(""));
          const frameRes = await GeminiRecipeExtractor.extractFromFramesAndContext(
            [thumbB64],
            videoTitle || "YouTube Short",
            videoAuthor,
            videoDescription || videoTitle || "",
            canonicalUrl,
            "YouTube",
            ctx.apiKey,
            thumbnailUrl
          );
          if (frameRes.hasRecipe && frameRes.recipe) {
            return finalizeRecipeResult(frameRes, "youtube_direct_gemini");
          }
        }
      } catch {}
    }

    // 7. Stage F: Context Reconstruction Fallback
    const fallbackRes = await GeminiRecipeExtractor.reconstructFromContext(
      videoTitle || "",
      videoAuthor,
      videoDescription,
      canonicalUrl,
      "YouTube",
      ctx.apiKey,
      thumbnailUrl
    );
    return finalizeRecipeResult(fallbackRes, "culinary_reconstruction");
  }
}
