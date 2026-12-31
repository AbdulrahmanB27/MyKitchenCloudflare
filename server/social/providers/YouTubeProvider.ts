import { AIError } from "../../aiProviders";
import { needAccess, noRecipe, toImport } from "../importResult";
import { combine, isComplete, readMedia, readPage, readText, type Reading } from "../recipeReader";
import { resolvePost } from "../resolvers/MediaResolver";
import { decodeHtmlEntities, findLinkedRecipe } from "../resolvers/WebRecipeRecovery";
import type { ExtractionContext, ImportResult, NormalizedSocialPost, SocialMediaProvider } from "../types";

interface VideoDetails {
  title?: string;
  author?: string;
  description?: string;
  seconds?: number;
  problem?: string;
}

async function readDetails(url: string): Promise<VideoDetails> {
  const [oembed, page] = await Promise.all([
    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, { signal: AbortSignal.timeout(6000) }).catch(() => null),
    fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36", "Accept-Language": "en-US,en;q=0.9" }, signal: AbortSignal.timeout(8000) })
      .then(response => response.ok ? response.text() : "").catch(() => ""),
  ]);
  if (oembed && [400, 404].includes(oembed.status)) return { problem: "There's no YouTube video at this link. It may have been removed." };
  if (oembed && [401, 403].includes(oembed.status)) return { problem: "This YouTube video is private, or its owner doesn't let other apps use it. Paste the recipe's text instead." };

  const data: any = oembed?.ok ? await oembed.json().catch(() => ({})) : {};
  const field = (name: string) => {
    const value = page.match(new RegExp(`"${name}"\\s*:\\s*("(?:\\\\.|[^"\\\\])*")`))?.[1];
    try { return value ? String(JSON.parse(value)) : undefined; } catch { return undefined; }
  };
  const fullDescription = page.match(/"attributedDescriptionBodyText"\s*:\s*\{\s*"content"\s*:\s*("(?:\\.|[^"\\])*")/)?.[1];
  return {
    title: data.title || decodeHtmlEntities(page.match(/<meta property="og:title" content="([^"]*)"/i)?.[1] ?? "") || undefined,
    author: data.author_name || field("ownerChannelName"),
    description: fullDescription ? JSON.parse(fullDescription) : field("shortDescription"),
    seconds: Number(field("lengthSeconds")) || undefined,
  };
}

export class YouTubeProvider implements SocialMediaProvider {
  readonly platform = "youtube";

  canHandle(url: string): boolean {
    return ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(new URL(url).hostname.toLowerCase());
  }

  async normalize(url: string): Promise<NormalizedSocialPost> {
    const { hostname, pathname, searchParams } = new URL(url);
    const id = (hostname.toLowerCase() === "youtu.be" ? pathname.slice(1) : searchParams.get("v") ?? pathname.match(/\/(?:shorts|embed|live)\/([^/]+)/)?.[1] ?? "").match(/^[\w-]{11}/)?.[0];
    if (!id) throw new AIError("other", "That YouTube link doesn't go to a video. Open the video, tap Share and copy its link.");
    return { platform: "youtube", sourceId: id, sourceKey: `youtube:${id}`, canonicalUrl: `https://www.youtube.com/watch?v=${id}` };
  }

  async extract(post: NormalizedSocialPost, { keys }: ExtractionContext): Promise<ImportResult> {
    const { title, author, description = "", seconds, problem } = await readDetails(post.canonicalUrl);
    if (problem) return noRecipe(post, problem);
    const extra = { thumbnailUrl: `https://i.ytimg.com/vi/${post.sourceId}/hqdefault.jpg`, author };

    // 1. The creator's own recipe page, when the description links to it
    const page = await findLinkedRecipe(description, title);
    if (page) return toImport(post, readPage(page), { ...extra, thumbnailUrl: page.image || extra.thumbnailUrl });

    // 2. The recipe written out in the description. Without amounts there it's only links and chapters.
    const info = { kind: "YouTube video", title, text: description.slice(0, 20000) };
    let reading: Reading | null = null;
    if ((description.match(/\p{N}+\s*(?:\p{L}|\/)/gu)?.length ?? 0) >= 3) {
      reading = await readText(needAccess(keys), { ...info, kind: "YouTube video's description" });
      if (isComplete(reading)) return toImport(post, reading, extra);
    }

    // 3. The video itself, which Gemini can watch from its link. The description may have the amounts and the video the steps.
    // What was already read isn't sent again, or its few steps get copied once more instead of the video's.
    const video = reading?.recipe ? { kind: info.kind, title } : info;
    let failure: unknown;
    try {
      reading = combine(reading, await readMedia(needAccess(keys, "video"), video, { videoUrl: post.canonicalUrl, seconds }));
    } catch (e) {
      failure = e;
      // Only a video that Gemini can't open is worth downloading
      const file = e instanceof AIError && e.code === "cant_open" ? await resolvePost({ url: post.canonicalUrl, platform: "youtube" }) : null;
      if (file?.videoBase64) {
        failure = null;
        reading = combine(reading, await readMedia(needAccess(keys, "video"), video, { media: [{ mimeType: file.mimeType || "video/mp4", data: file.videoBase64 }], seconds }));
      }
    }

    // Never guess from the title when the video couldn't be watched
    if (failure && !reading?.recipe) throw failure;
    const result = toImport(post, reading!, extra);
    return failure ? { ...result, missingDetails: [...result.missingDetails, "What the video adds, because it couldn't be watched this time"] } : result;
  }
}
