import type { MediaResolver, ResolvedMedia, SupportedPlatform } from "../types";
import { findRecipeUrlInText, fetchSchemaRecipe } from "./WebRecipeRecovery";

/**
 * 2. Direct Embed & OpenGraph Resolver (Worker-Safe Lightweight Fallback)
 * Uses public oEmbed endpoints, Instagram embed contextJSON, and OpenGraph meta tags.
 */
export class DirectEmbedResolver implements MediaResolver {
  name = "direct_embed";

  canHandle(platform: SupportedPlatform): boolean {
    return platform === "instagram" || platform === "tiktok" || platform === "web";
  }

  async resolve(input: { url: string; platform: SupportedPlatform }): Promise<ResolvedMedia | null> {
    const { url, platform } = input;
    try {
      if (platform === "web") {
        const schema = await fetchSchemaRecipe(url);
        if (schema) {
          return {
            platform: "web",
            sourceId: url,
            title: schema.name || "Web Recipe",
            caption: schema.description || "",
            thumbnailUrl: schema.image,
            recipeWebsiteUrl: url,
            recipeWebsiteData: schema,
            resolverUsed: this.name,
          };
        }
        return null;
      }

      if (platform === "tiktok") {
        const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
        const res = await fetch(oembedUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          },
        });
        if (res.ok) {
          const data: any = await res.json();
          const caption = data.title || "";
          if (!caption && !data.author_name) return null;

          let recipeWebsiteUrl: string | undefined = undefined;
          let recipeWebsiteData: any = undefined;
          const discoveredUrl = findRecipeUrlInText(caption);
          if (discoveredUrl) {
            recipeWebsiteUrl = discoveredUrl;
            const schema = await fetchSchemaRecipe(discoveredUrl);
            if (schema) recipeWebsiteData = schema;
          }

          return {
            platform,
            sourceId: url,
            title: data.title || "",
            creator: data.author_name || "",
            caption,
            thumbnailUrl: data.thumbnail_url,
            recipeWebsiteUrl,
            recipeWebsiteData,
            resolverUsed: this.name,
          };
        }
      }

      if (platform === "instagram") {
        const match = url.match(/\/(?:reel|p|reels)\/([A-Za-z0-9_-]+)/);
        const shortcode = match ? match[1] : null;
        const embedUrl = shortcode
          ? `https://www.instagram.com/p/${shortcode}/embed/captioned/`
          : url.endsWith("/")
          ? `${url}embed/captioned/`
          : `${url}/embed/captioned/`;

        const res = await fetch(embedUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9",
          },
        });

        let cleanCaption = "";
        let creator: string | undefined = undefined;
        let thumbnailUrl: string | undefined = undefined;
        let directVideoUrl: string | undefined = undefined;

        if (res.ok) {
          const html = await res.text();
          // 1. Parse contextJSON if present
          const ctxMatch = html.match(/"contextJSON"\s*:\s*("(?:\\.|[^"\\])*")/);
          if (ctxMatch) {
            try {
              const rawStr = JSON.parse(ctxMatch[1]);
              const ctxData = JSON.parse(rawStr);
              const media =
                ctxData?.gql_data?.shortcode_media || ctxData?.shortcode_media || {};
              creator = media?.owner?.username || media?.owner?.full_name;
              const edges = media?.edge_media_to_caption?.edges;
              if (Array.isArray(edges) && edges[0]?.node?.text) {
                cleanCaption = edges[0].node.text.trim();
              }
              thumbnailUrl = media?.display_url || media?.thumbnail_src;
              directVideoUrl = media?.video_url;
            } catch {}
          }

          // 2. Fallback HTML tags
          if (!cleanCaption) {
            const captionMatch = html.match(/<div class="Caption"[^>]*>([\s\S]*?)<\/div>/i);
            if (captionMatch) {
              cleanCaption = captionMatch[1]
                .replace(/<div class="CaptionComments"[\s\S]*$/i, "")
                .replace(/<a class="CaptionUsername"[^>]*>[^<]*<\/a>/i, "")
                .replace(/<br\s*\/?>/gi, "\n")
                .replace(/<[^>]+>/g, " ")
                .trim();
            }
          }
          if (!creator) {
            const authorMatch =
              html.match(/<a[^>]+class="[^"]*CaptionUsername[^"]*"[^>]*>([^<]+)<\/a>/i) ||
              html.match(/<span[^>]+class="[^"]*UsernameText[^"]*"[^>]*>([^<]+)<\/span>/i) ||
              html.match(/<a[^>]+class="[^"]*UsernameText[^"]*"[^>]*>([^<]+)<\/a>/i);
            if (authorMatch) creator = authorMatch[1].trim();
          }
        }

        // 3. OpenGraph crawler fallback
        if ((!cleanCaption || !thumbnailUrl) && shortcode) {
          try {
            const ogRes = await fetch(`https://www.instagram.com/p/${shortcode}/`, {
              headers: { "User-Agent": "facebookexternalhit/1.1" },
            });
            if (ogRes.ok) {
              const ogHtml = await ogRes.text();
              const ogDesc = ogHtml.match(/<meta property="og:description" content="([^"]+)"/i);
              const ogImg = ogHtml.match(/<meta property="og:image" content="([^"]+)"/i);
              if (ogDesc && !cleanCaption) {
                const rawDesc = ogDesc[1];
                const qMatch = rawDesc.match(/:\s*"([\s\S]+)"\.?\s*$/);
                cleanCaption = (qMatch ? qMatch[1] : rawDesc).trim();
              }
              if (ogImg && !thumbnailUrl) {
                thumbnailUrl = ogImg[1].replace(/&amp;/g, "&");
              }
            }
          } catch {}
        }

        if (cleanCaption || creator || thumbnailUrl || directVideoUrl) {
          let recipeWebsiteUrl: string | undefined = undefined;
          let recipeWebsiteData: any = undefined;
          const discoveredUrl = findRecipeUrlInText(cleanCaption);
          if (discoveredUrl) {
            recipeWebsiteUrl = discoveredUrl;
            const schema = await fetchSchemaRecipe(discoveredUrl);
            if (schema) recipeWebsiteData = schema;
          }

          return {
            platform,
            sourceId: shortcode || url,
            directVideoUrl,
            caption: cleanCaption,
            description: cleanCaption,
            title: cleanCaption.slice(0, 80) || "Instagram Recipe",
            creator,
            thumbnailUrl,
            recipeWebsiteUrl,
            recipeWebsiteData,
            resolverUsed: this.name,
          };
        }
      }
    } catch (err: any) {
      console.warn(`[DirectEmbedResolver] Error resolving ${platform}:`, err?.message || err);
    }
    return null;
  }
}

/**
 * 3. Supadata Resolver (Optional Plug-In if SUPADATA_API_KEY is present)
 */
export class SupadataResolver implements MediaResolver {
  name = "supadata";

  canHandle(platform: SupportedPlatform): boolean {
    return platform === "instagram" || platform === "tiktok";
  }

  async resolve(input: { url: string; platform: SupportedPlatform; env?: any }): Promise<ResolvedMedia | null> {
    const apiKey = input.env?.SUPADATA_API_KEY || (typeof process !== "undefined" ? process.env?.SUPADATA_API_KEY : undefined);
    if (!apiKey) return null;

    try {
      const endpoint =
        input.platform === "instagram"
          ? "https://api.supadata.ai/v1/instagram/post"
          : "https://api.supadata.ai/v1/tiktok/video";

      const res = await fetch(`${endpoint}?url=${encodeURIComponent(input.url)}`, {
        headers: { "x-api-key": apiKey },
      });

      if (res.ok) {
        const data: any = await res.json();
        return {
          platform: input.platform,
          sourceId: data.id || input.url,
          directVideoUrl: data.video_url || data.download_url,
          caption: data.caption || data.description || "",
          description: data.description || "",
          title: data.caption?.slice(0, 80) || "Social Video",
          creator: data.author?.username || data.author?.name,
          thumbnailUrl: data.thumbnail_url,
          resolverUsed: this.name,
        };
      }
    } catch (err: any) {
      console.warn("[SupadataResolver] Failed:", err?.message || err);
    }
    return null;
  }
}

// Resolvers that only work on a computer. server.ts adds yt-dlp here. It can't run on Cloudflare.
export const localResolvers: MediaResolver[] = [];

/**
 * Composite Resolver that chains resolvers in order of capability
 */
export class CompositeMediaResolver {
  private resolvers: MediaResolver[];

  constructor() {
    this.resolvers = [
      ...localResolvers,          // Primary, on a computer: Python yt-dlp + curl_cffi + FFmpeg + WebRecipeRecovery
      new DirectEmbedResolver(),  // Worker-compatible oEmbed + contextJSON + OpenGraph fallback
      new SupadataResolver(),     // Optional external API fallback
    ];
  }

  async resolve(input: { url: string; platform: SupportedPlatform; cookie?: string; env?: any }): Promise<ResolvedMedia | null> {
    for (const resolver of this.resolvers) {
      if (resolver.canHandle(input.platform)) {
        try {
          const res = await resolver.resolve(input);
          if (
            res &&
            (res.videoBuffer ||
              res.directVideoUrl ||
              res.recipeWebsiteData ||
              res.coverImageBase64 ||
              (res.caption && res.caption.length > 5))
          ) {
            return res;
          }
        } catch {
          // Continue to next resolver
        }
      }
    }
    return null;
  }
}
