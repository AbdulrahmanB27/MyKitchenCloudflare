import type { MediaResolver, ResolvedMedia, SupportedPlatform } from "../types";
import { decodeHtmlEntities } from "./WebRecipeRecovery";

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function readTikTok(url: string): Promise<ResolvedMedia | null> {
  const response = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, { headers: { "User-Agent": BROWSER }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const data: any = await response.json();
  return { caption: data.title || "", creator: data.author_name || undefined, thumbnailUrl: data.thumbnail_url };
}

// Instagram shows a public post's caption in the version of the post that other sites can embed
async function readInstagram(url: string): Promise<ResolvedMedia | null> {
  const id = url.match(/\/(?:reel|p|reels)\/([A-Za-z0-9_-]+)/)?.[1];
  if (!id) return null;
  const post: ResolvedMedia = { caption: "" };

  const embed = await fetch(`https://www.instagram.com/p/${id}/embed/captioned/`, { headers: { "User-Agent": BROWSER, "Accept-Language": "en-US,en;q=0.9" }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (embed?.ok) {
    const html = await embed.text();
    const json = html.match(/"contextJSON"\s*:\s*("(?:\\.|[^"\\])*")/);
    if (json) {
      try {
        const data = JSON.parse(JSON.parse(json[1]));
        const media = data?.gql_data?.shortcode_media || data?.shortcode_media || {};
        post.caption = media.edge_media_to_caption?.edges?.[0]?.node?.text?.trim() || "";
        post.creator = media.owner?.username;
        post.thumbnailUrl = media.display_url || media.thumbnail_src;
      } catch { /* Instagram changed it. Read the page itself. */ }
    }
    if (!post.caption) {
      const caption = html.match(/<div class="Caption"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? "";
      post.caption = caption
        .replace(/<a class="CaptionUsername"[^>]*>[^<]*<\/a>/i, "")
        .split(/<br\s*\/?>/i).map(decodeHtmlEntities).join("\n").trim();
    }
    post.creator ??= html.match(/class="[^"]*(?:CaptionUsername|UsernameText)[^"]*"[^>]*>([^<]+)</i)?.[1].trim();
  }

  if (!post.caption || !post.thumbnailUrl) {
    const page = await fetch(`https://www.instagram.com/p/${id}/`, { headers: { "User-Agent": "facebookexternalhit/1.1" }, signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (page?.ok) {
      const html = await page.text();
      const meta = (name: string) => html.match(new RegExp(`<meta property="og:${name}" content="([^"]*)"`, "i"))?.[1] ?? "";
      // 12K likes, 80 comments - cook on May 1, 2026: "The caption"
      const caption = meta("description").split(/\r?\n|&#10;/).map(decodeHtmlEntities).join("\n").match(/:\s*["“]([\s\S]+)["”]\.?\s*$/)?.[1];
      if (caption && !post.caption) post.caption = caption.trim();
      if (!post.thumbnailUrl && meta("image")) post.thumbnailUrl = decodeHtmlEntities(meta("image"));
    }
  }
  return post.caption || post.thumbnailUrl ? post : null;
}

// Resolvers that only work on a computer. server.ts adds yt-dlp here, which can also download the video. It can't run on Cloudflare.
export const localResolvers: MediaResolver[] = [];

export async function resolvePost(input: { url: string; platform: SupportedPlatform; cookie?: string }): Promise<ResolvedMedia | null> {
  for (const resolver of localResolvers) {
    const post = await resolver.resolve(input).catch(() => null);
    if (post && (post.videoBase64 || post.caption)) return post;
  }
  try {
    if (input.platform === "tiktok") return await readTikTok(input.url);
    if (input.platform === "instagram") return await readInstagram(input.url);
  } catch (e: any) {
    console.warn(`Couldn't read the ${input.platform} post:`, e?.message || e);
  }
  return null;
}
