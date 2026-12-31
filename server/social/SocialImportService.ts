import type {
  ExtractionContext,
  SocialExtractionResult,
  SocialMediaProvider,
} from "./types";
import { YouTubeProvider } from "./providers/YouTubeProvider";
import { InstagramProvider } from "./providers/InstagramProvider";
import { TikTokProvider } from "./providers/TikTokProvider";
import { WebRecipeProvider } from "./providers/WebRecipeProvider";
import { SocialRecipeCache } from "./cache";

const inFlightExtractions = new Map<string, Promise<SocialExtractionResult>>();

// On Cloudflare a request can't wait for work that another request started
const canShareExtractions = typeof navigator === "undefined" || navigator.userAgent !== "Cloudflare-Workers";

export class SocialImportService {
  private providers: SocialMediaProvider[];

  constructor() {
    this.providers = [
      new YouTubeProvider(),
      new InstagramProvider(),
      new TikTokProvider(),
      new WebRecipeProvider(),
    ];
  }

  /**
   * Detect the appropriate social or web recipe provider for a URL
   */
  getProvider(url: string): SocialMediaProvider | null {
    if (!url || typeof url !== "string") return null;
    for (const provider of this.providers) {
      if (provider.canHandle(url)) {
        return provider;
      }
    }
    return null;
  }

  /**
   * Main Orchestration Pipeline:
   * 1. Detect provider & normalize URL into canonical sourceKey
   * 2. Check Cloudflare D1 / in-memory cache
   * 3. Deduplicate concurrent in-flight requests for the same sourceKey
   * 4. Execute platform-specific progressive extraction
   * 5. Cache valid recipe results in Cloudflare D1
   */
  async importSocialUrl(
    url: string,
    ctx: ExtractionContext = {}
  ): Promise<SocialExtractionResult> {
    const startTime = Date.now();
    const provider = this.getProvider(url);

    if (!provider) {
      throw new Error(
        `UNSUPPORTED_PLATFORM: Only YouTube, Instagram, TikTok, and public recipe website URLs are supported. Received: ${url}`
      );
    }

    // 1. Normalize URL & generate stable sourceKey
    const normalized = await provider.normalize(url);
    const { sourceKey, platform, sourceId } = normalized;

    // 2. Check Cloudflare D1 cache first
    const db = ctx.env?.DB;
    const cachedResult = await SocialRecipeCache.get(db, sourceKey);
    if (cachedResult) {
      console.log(
        `[SocialImport] Cache HIT for ${sourceKey} in ${Date.now() - startTime}ms`
      );
      return cachedResult;
    }

    // 3. Deduplicate concurrent duplicate requests for the same post
    const existingInFlight = canShareExtractions ? inFlightExtractions.get(sourceKey) : undefined;
    if (existingInFlight) {
      console.log(`[SocialImport] Joining in-flight extraction for ${sourceKey}`);
      return existingInFlight;
    }

    // 4. Execute platform-specific extraction pipeline
    console.log(
      `[SocialImport] Cache MISS for ${sourceKey}. Starting ${platform} extraction...`
    );

    const extractionPromise = (async () => {
      try {
        const result = await provider.extract(normalized, ctx);

        // 5. Persist to Cloudflare D1 cache if extraction succeeded
        if (result.hasRecipe && result.recipe) {
          await SocialRecipeCache.set(db, result);
        }

        const durationMs = Date.now() - startTime;
        console.log(
          JSON.stringify({
            event: "social_import_completed",
            platform,
            sourceId,
            sourceKey,
            extractionMethod: result.extractionMethod,
            cached: result.cached,
            hasRecipe: result.hasRecipe,
            confidence: result.confidence,
            model: result.model,
            durationMs,
          })
        );

        return result;
      } finally {
        inFlightExtractions.delete(sourceKey);
      }
    })();

    inFlightExtractions.set(sourceKey, extractionPromise);
    return extractionPromise;
  }
}

export const socialImportService = new SocialImportService();
