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
