import fs from "fs";
import os from "os";
import path from "path";
import type { MediaResolver, ResolvedMedia, SupportedPlatform } from "../types";
import { findRecipeUrlInText, fetchSchemaRecipe } from "./WebRecipeRecovery";

/**
 * 1. Open-Source Python + yt-dlp + FFmpeg + curl_cffi Resolver (Primary)
 * Executes server/social/resolvers/python_resolver.py (or falls back to direct yt-dlp CLI)
 * to retrieve full caption, creator, comments, original recipe website (Schema.org JSON-LD),
 * direct video/audio buffer, or high-res cover/keyframe images.
 */
export class LocalYtDlpResolver implements MediaResolver {
  name = "local_yt_dlp";

  canHandle(platform: SupportedPlatform): boolean {
    return (
      (platform === "instagram" ||
        platform === "tiktok" ||
        platform === "youtube" ||
        platform === "web") &&
      typeof process !== "undefined" &&
      typeof process.kill === "function"
    );
  }

  async resolve(input: { url: string; platform: SupportedPlatform; cookie?: string }): Promise<ResolvedMedia | null> {
    const { url, platform, cookie } = input;
    if (typeof process === "undefined" || typeof process.kill !== "function") return null;

    let childProcess: any;
    try {
      childProcess = await import("child_process");
    } catch {
      return null;
    }

    const execFileAsync = (cmd: string, args: string[], options: any) => {
      return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        childProcess.execFile(cmd, args, options, (err: any, stdout: string, stderr: string) => {
          if (err) reject(err);
          else resolve({ stdout, stderr });
        });
      });
    };

    const pylibsPath = path.resolve(process.cwd(), ".pylibs");
    const pyEnv = {
      ...process.env,
      PYTHONPATH: process.env.PYTHONPATH ? `${pylibsPath}:${process.env.PYTHONPATH}` : pylibsPath,
    };

    // 1. Primary path: Invoke python_resolver.py (yt-dlp + curl_cffi Chrome impersonation + FFmpeg + WebRecipeFetcher)
    try {
      const scriptPath = path.resolve(process.cwd(), "server/social/resolvers/python_resolver.py");
      if (fs.existsSync(scriptPath)) {
        const pyArgs = [scriptPath, url, platform];
        if (cookie && cookie.trim()) {
          pyArgs.push("--cookie", cookie.trim());
        }

        const { stdout } = await execFileAsync("python3", pyArgs, {
          timeout: 32000,
          maxBuffer: 45 * 1024 * 1024,
          killSignal: "SIGKILL",
          env: pyEnv,
        });

        if (stdout && stdout.trim()) {
          const data = JSON.parse(stdout.trim());
          if (!data.error) {
            const videoBuffer = data.videoBase64 ? Buffer.from(data.videoBase64, "base64") : undefined;
            return {
              platform,
              sourceId: data.sourceId || url,
              directVideoUrl: data.directVideoUrl,
              caption: data.caption || data.description || "",
              description: data.description || data.caption || "",
              title: data.title || (data.caption ? data.caption.slice(0, 80) : ""),
              creator: data.creator,
              thumbnailUrl: data.thumbnailUrl,
              mimeType: data.mimeType || (videoBuffer ? "video/mp4" : undefined),
              videoBuffer,
              coverImageBase64: data.coverImageBase64,
              keyframesBase64: Array.isArray(data.keyframesBase64) ? data.keyframesBase64 : undefined,
              recipeWebsiteUrl: data.recipeWebsiteUrl,
              recipeWebsiteData: data.recipeWebsiteData,
              resolverUsed: data.resolverUsed || this.name,
            };
          }
        }
      }
    } catch (pyErr: any) {
      console.warn(`[LocalYtDlpResolver] python_resolver.py warning for ${platform}:`, pyErr?.message || pyErr);
    }

    if (platform === "web") {
      return null;
    }

    // 2. Fallback direct python3 -m yt_dlp CLI invocation
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mykitchen-res-"));
    try {
      const cookieHeader =
        cookie && cookie.trim()
          ? cookie.includes("=")
            ? cookie.trim()
            : `sessionid=${cookie.trim()}`
          : null;

      let meta: any = null;
      try {
        const dumpArgs = [
          "-m",
          "yt_dlp",
          "-4",
          "--js-runtimes",
          "node",
          "--dump-json",
          "--no-playlist",
          "--no-warnings",
          "--skip-download",
          url,
        ];
        if (cookieHeader) dumpArgs.push("--add-header", `Cookie: ${cookieHeader}`);

        const { stdout } = await execFileAsync("python3", dumpArgs, {
          timeout: 12000,
          maxBuffer: 15 * 1024 * 1024,
          killSignal: "SIGKILL",
          env: pyEnv,
        });
        meta = JSON.parse(stdout.trim().split("\n")[0]);
      } catch {}

      const caption = meta?.description || meta?.caption || "";
      const title = meta?.title || caption.slice(0, 80) || "";
      const creator = meta?.uploader || meta?.channel || "";
      const directVideoUrl = meta?.url || meta?.direct_url;

      let recipeWebsiteUrl: string | undefined = undefined;
      let recipeWebsiteData: any = undefined;
      const discoveredUrl = findRecipeUrlInText(caption);
      if (discoveredUrl) {
        recipeWebsiteUrl = discoveredUrl;
        const schema = await fetchSchemaRecipe(discoveredUrl);
        if (schema) recipeWebsiteData = schema;
      }

      // Download video buffer if caption does not already have a full written recipe
      const hasDetailedCaption =
        caption.length > 100 &&
        (caption.toLowerCase().includes("ingredient") ||
          caption.toLowerCase().includes("tbsp") ||
          caption.toLowerCase().includes("tsp") ||
          caption.toLowerCase().includes("cup"));

      let videoBuffer: Buffer | undefined = undefined;
      if (!hasDetailedCaption && !recipeWebsiteData) {
        try {
          const dlArgs = [
            "-m",
            "yt_dlp",
            "-4",
            "--js-runtimes",
            "node",
            "--no-playlist",
            "--no-warnings",
            "--max-filesize",
            "25M",
            "-f",
            "b[filesize<20M]/b[height<=720]/bestvideo[height<=720]+bestaudio/best",
            "--merge-output-format",
            "mp4",
            "-o",
            path.join(tempDir, "clip.%(ext)s"),
            url,
          ];
          if (cookieHeader) dlArgs.push("--add-header", `Cookie: ${cookieHeader}`);

          await execFileAsync("python3", dlArgs, {
            timeout: 16000,
            killSignal: "SIGKILL",
            env: pyEnv,
          });

          const files = fs.readdirSync(tempDir);
          const videoFile = files.find(
            (f) => f.startsWith("clip") && !f.endsWith(".part") && !f.endsWith(".ytdl")
          );
          if (videoFile) {
            videoBuffer = fs.readFileSync(path.join(tempDir, videoFile));
          }
        } catch {}
      }

      if (videoBuffer || directVideoUrl || caption) {
        return {
          platform,
          sourceId: meta?.id || url,
          directVideoUrl,
          caption,
          description: caption,
          title,
          creator,
          thumbnailUrl: meta?.thumbnail,
          videoBuffer,
          mimeType: videoBuffer ? "video/mp4" : undefined,
          recipeWebsiteUrl,
          recipeWebsiteData,
          resolverUsed: this.name,
        };
      }
    } catch (err: any) {
      console.warn(`[LocalYtDlpResolver] Resolution warning for ${platform}:`, err?.message || err);
    } finally {
      try {
        if (fs.existsSync(tempDir)) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      } catch {}
    }

    return null;
  }
}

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
    return (
      typeof process !== "undefined" &&
      Boolean(process.env?.SUPADATA_API_KEY) &&
      (platform === "instagram" || platform === "tiktok")
    );
  }

  async resolve(input: { url: string; platform: SupportedPlatform }): Promise<ResolvedMedia | null> {
    const apiKey = process.env.SUPADATA_API_KEY;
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

/**
 * Composite Resolver that chains resolvers in order of capability
 */
export class CompositeMediaResolver {
  private resolvers: MediaResolver[];

  constructor() {
    this.resolvers = [
      new LocalYtDlpResolver(),   // Primary: Python yt-dlp + curl_cffi + FFmpeg + WebRecipeRecovery
      new DirectEmbedResolver(),  // Worker-compatible oEmbed + contextJSON + OpenGraph fallback
      new SupadataResolver(),     // Optional external API fallback
    ];
  }

  async resolve(input: { url: string; platform: SupportedPlatform; cookie?: string }): Promise<ResolvedMedia | null> {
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
