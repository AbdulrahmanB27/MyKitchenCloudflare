import { AIError } from "../../aiProviders";
import { needAccess, noRecipe, SOURCE_NAMES, toImport } from "../importResult";
import { combine, isComplete, readMedia, readPage, readText, type Reading } from "../recipeReader";
import { resolvePost } from "../resolvers/MediaResolver";
import { findLinkedRecipe } from "../resolvers/WebRecipeRecovery";
import type { ExtractionContext, ImportResult, NormalizedSocialPost, SocialMediaProvider } from "../types";

const HOSTS = {
  instagram: ["instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am"],
  tiktok: ["tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"],
};

// An Instagram or TikTok post. The recipe comes from its caption, or from a recipe page the caption links to.
// The video itself is only watched where the server can download it, which isn't on Cloudflare.
export class SocialPostProvider implements SocialMediaProvider {
  constructor(readonly platform: "instagram" | "tiktok") {}

  canHandle(url: string): boolean {
    return HOSTS[this.platform].includes(new URL(url).hostname.toLowerCase());
  }

  async normalize(url: string): Promise<NormalizedSocialPost> {
    if (this.platform === "instagram") {
      const id = new URL(url).pathname.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]{5,})/)?.[1];
      if (!id) throw new AIError("other", "That Instagram link doesn't go to a post. Open the post, tap Share and copy its link.");
      return { platform: "instagram", sourceId: id, sourceKey: `instagram:${id}`, canonicalUrl: `https://www.instagram.com/reel/${id}/` };
    }

    // The app's own share links are short, and lead to the real one
    let address = url;
    if (!/\/(?:video|photo)\/\d+/.test(address)) {
      const response = await fetch(address, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X)" }, signal: AbortSignal.timeout(8000) }).catch(() => null);
      if (response?.url) address = response.url;
    }
    const id = address.match(/\/(?:video|photo)\/(\d+)/)?.[1];
    if (!id) throw new AIError("other", "That TikTok link doesn't go to a video. Open the video, tap Share and copy its link.");
    return { platform: "tiktok", sourceId: id, sourceKey: `tiktok:${id}`, canonicalUrl: address.split("?")[0] };
  }

  async extract(post: NormalizedSocialPost, { keys, instagramCookie }: ExtractionContext): Promise<ImportResult> {
    const site = SOURCE_NAMES[this.platform];
    const found = await resolvePost({ url: post.canonicalUrl, platform: this.platform, cookie: instagramCookie });
    if (!found) {
      return noRecipe(post, `${site} didn't let the app read this post. It may be private. Save the clip and upload it here, or paste the caption.`, { needsClip: true });
    }
    const { caption, creator, thumbnailUrl } = found;
    const extra = { thumbnailUrl, author: creator };

    const page = await findLinkedRecipe(caption, found.title);
    if (page) return toImport(post, readPage(page), { ...extra, thumbnailUrl: page.image || thumbnailUrl });

    const info = { kind: `${site} post`, text: caption };
    // "Creamy garlic chicken 😍" can't be a recipe, so don't spend a request on it
    let reading: Reading | null = caption.trim().length >= 40 || /\p{N}/u.test(caption) ? await readText(needAccess(keys), info) : null;

    if (!isComplete(reading) && (found.videoBase64 || found.keyframesBase64)) {
      const media = found.videoBase64 ? [{ mimeType: found.mimeType || "video/mp4", data: found.videoBase64 }] : found.keyframesBase64!.map(data => ({ mimeType: "image/jpeg", data }));
      reading = combine(reading, await readMedia(needAccess(keys, found.videoBase64 ? "video" : "text"), info, { media }));
    }

    if (reading?.recipe) {
      const result = toImport(post, reading, extra);
      // The caption often has only the ingredients, with the steps in the video
      return isComplete(reading) || reading.basis === "video" ? result : { ...result, needsClip: true };
    }
    if (reading?.reason === "not_food" || reading?.basis === "video") return toImport(post, reading, extra);
    return noRecipe(post, "The caption doesn't give the recipe, and the app can't watch this video from its link. Save the clip and upload it here, or paste the text.", { needsClip: true, thumbnailUrl });
  }
}
