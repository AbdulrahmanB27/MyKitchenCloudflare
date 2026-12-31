import { execFile } from "child_process";
import path from "path";
import { promisify } from "util";
import type { MediaResolver, ResolvedMedia, SupportedPlatform } from "../types";

const run = promisify(execFile);
const SCRIPT = path.resolve(process.cwd(), "server/social/resolvers/python_resolver.py");
const LIBRARIES = path.resolve(process.cwd(), ".pylibs");

// Gets a post's caption, its subtitles and the video itself with yt-dlp and FFmpeg, where Python has them
export class LocalYtDlpResolver implements MediaResolver {
  name = "local_yt_dlp";

  async resolve({ url, platform, cookie }: { url: string; platform: SupportedPlatform; cookie?: string }): Promise<ResolvedMedia | null> {
    if (platform === "web") return null;
    try {
      const { stdout } = await run("python3", [SCRIPT, url, platform, ...(cookie?.trim() ? ["--cookie", cookie.trim()] : [])], {
        timeout: 32000,
        maxBuffer: 45 * 1024 * 1024,
        killSignal: "SIGKILL",
        env: { ...process.env, PYTHONPATH: [LIBRARIES, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
      });
      const post = JSON.parse(stdout);
      if (post.error) return null;
      return {
        caption: post.caption || post.description || "",
        title: post.title || undefined,
        creator: post.creator || undefined,
        thumbnailUrl: post.thumbnailUrl || undefined,
        mimeType: post.mimeType || "video/mp4",
        videoBase64: post.videoBase64 || undefined,
        keyframesBase64: Array.isArray(post.keyframesBase64) && post.keyframesBase64.length > 0 ? post.keyframesBase64 : undefined,
      };
    } catch (e: any) {
      // The command holds the Instagram cookie, so only say what went wrong
      console.warn(`yt-dlp couldn't read this ${platform} post:`, e?.code || e?.signal || "bad answer");
      return null;
    }
  }
}
