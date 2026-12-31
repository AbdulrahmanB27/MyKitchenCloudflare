import { Router } from "express";
import { GoogleGenAI, Type } from "@google/genai";
import { RECIPE_AGENT_RULES_TEXT } from "../services/recipeAgentRules";
import { tryDownloadSocialVideo, optimizeVideoForAI, extractYouTubeMetadata } from "./videoProcessor";
import { generateSmartRecipeTitle } from "../utils/recipeTitleGenerator";

export const aiRouter = Router();

function getAIClient(customKey?: string) {
  const apiKey = (customKey && customKey.trim()) || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("No Gemini API key available. Please configure an API key in Settings.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Resilient model invoker: uses gemini-3.1-flash-lite (high RPM/RPD), falls back to gemini-3.8-flash, then gemini-flash-latest
// Includes automatic retry with exponential backoff for temporary 503 demand spikes and 429 rate limits
async function generateGeminiWithFallback(ai: GoogleGenAI, params: any) {
  const models = ["gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-flash-latest"];
  let lastErr: any = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await ai.models.generateContent({
          ...params,
          model,
        });
        return res;
      } catch (err: any) {
        lastErr = err;
        const msg = (err?.message || String(err)).toLowerCase();
        const isTemporary = msg.includes("503") || msg.includes("unavailable") || msg.includes("high demand") || msg.includes("429") || msg.includes("resource_exhausted");
        if (isTemporary && attempt < 2) {
          const delay = 1000 * (attempt + 1);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }
        console.warn(`Model ${model} attempt ${attempt} failed:`, err?.message || err);
        break; // proceed to fallback model
      }
    }
  }
  throw lastErr;
}

// Timeout-protected fetch helper to prevent 504 Gateway Timeouts on blocked/slow platforms (Instagram/TikTok)
async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 4000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    return res;
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

function extractRequestInfo(req: any) {
  const provider = (req.headers['x-ai-provider'] || req.body?.provider || 'gemini') as 'gemini' | 'openai' | 'claude';
  const geminiKey = (req.headers['x-gemini-api-key'] || req.body?.customKey || '') as string;
  const openaiKey = (req.headers['x-openai-api-key'] || req.body?.openaiApiKey || '') as string;
  const claudeKey = (req.headers['x-claude-api-key'] || req.body?.claudeApiKey || '') as string;
  const instagramCookie = (req.headers['x-instagram-cookie'] || req.body?.instagramCookie || process.env.INSTAGRAM_COOKIE || '') as string;
  return { provider, geminiKey: geminiKey.trim(), openaiKey: openaiKey.trim(), claudeKey: claudeKey.trim(), instagramCookie: instagramCookie.trim() };
}

// 1. Status Check
aiRouter.get("/status", (req, res) => {
  const hasSystemKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.length > 5);
  res.json({
    status: "ok",
    hasPreinstalledKey: hasSystemKey,
    recommendedProvider: "gemini",
    supportedProviders: ["gemini", "openai", "claude"],
    defaultModel: "gemini-3.1-flash-lite",
  });
});

// Helper for OpenAI JSON response parsing
async function callOpenAI(apiKey: string, systemPrompt: string, userContent: any[], model = "gpt-4o-mini") {
  if (!apiKey) {
    throw new Error("OpenAI API key is missing. Please enter your OpenAI key in Settings.");
  }

  const messages: any[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userContent },
  ];

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenAI API error (${response.status}): ${errText}`);
  }

  const data: any = await response.json();
  const text = data.choices?.[0]?.message?.content || "{}";
  return JSON.parse(text);
}

// Helper for Claude JSON response parsing
async function callClaude(apiKey: string, systemPrompt: string, userContent: any[], model = "claude-3-5-haiku-20241022") {
  if (!apiKey) {
    throw new Error("Claude (Anthropic) API key is missing. Please enter your Anthropic key in Settings.");
  }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 3000,
      system: `${systemPrompt}\nIMPORTANT: You must return ONLY raw, valid JSON with no markdown wrapping, no backticks, and no extra commentary.`,
      messages: [
        { role: "user", content: userContent },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Claude API error (${response.status}): ${errText}`);
  }

  const data: any = await response.json();
  let text = data.content?.[0]?.text || "{}";
  text = text.replace(/```json/gi, '').replace(/```/g, '').trim();
  return JSON.parse(text);
}

// Recipe Extraction Schema for Gemini enforcing Zero-Hallucination Agent Rules
const agentExtractionSchema = {
  type: Type.OBJECT,
  properties: {
    hasRecipe: {
      type: Type.BOOLEAN,
      description: "True ONLY if source media contains a verified culinary recipe. False if entertainment, music, comedy, vlog, non-food, or lacks ingredients/instructions.",
    },
    rejectionReason: {
      type: Type.STRING,
      description: "Required when hasRecipe is false. Clear explanation of why content is not a recipe (e.g. 'Content is a music video and contains no recipe instructions.').",
    },
    confidence: {
      type: Type.STRING,
      description: "'high' (verified ingredients & steps), 'medium' (clear demo, some quantities to taste), 'low' (partial data), or 'none' (rejected).",
    },
    evidenceSummary: {
      type: Type.STRING,
      description: "Factual summary of where the recipe evidence was detected in the media (e.g. 'Extracted from creator video caption and visible ingredients').",
    },
    missingDetails: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Items or measurements left to taste or not stated by the creator. Do NOT invent them.",
    },
    recipe: {
      type: Type.OBJECT,
      description: "The extracted recipe. Must only be provided when hasRecipe is true.",
      properties: {
        name: { type: Type.STRING, description: "Authentic recipe title from source" },
        description: { type: Type.STRING, description: "Factual 1-2 sentence description of dish based strictly on source" },
        prepTime: { type: Type.INTEGER, description: "Prep time in minutes if stated, else 0" },
        cookTime: { type: Type.INTEGER, description: "Cook time in minutes if stated, else 0" },
        servings: { type: Type.INTEGER, description: "Servings count if stated, else 4" },
        yieldUnit: { type: Type.STRING, description: "e.g. servings, portions, bowls" },
        categories: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Entrees, Sides, Desserts, Breakfast, Snacks",
        },
        tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Descriptive tags like Quick, Pasta, TikTok, Instagram, Dinner",
        },
        ingredients: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              amount: { type: Type.NUMBER, description: "Numeric amount if specified" },
              unit: { type: Type.STRING, description: "Unit if specified" },
              item: { type: Type.STRING, description: "Clean ingredient name" },
              original: { type: Type.STRING, description: "Exact line as stated or shown" },
            },
            required: ["item", "original"],
          },
        },
        instructions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              step: { type: Type.INTEGER },
              text: { type: Type.STRING, description: "Actionable cooking step observed" },
            },
            required: ["step", "text"],
          },
        },
        cookware: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        storageNotes: { type: Type.STRING },
      },
    },
  },
  required: [
    "hasRecipe",
    "confidence",
    "evidenceSummary",
    "missingDetails",
  ],
};

// 2. Social Video / Post / Link to Recipe
aiRouter.post("/video-recipe", async (req, res) => {
  try {
    const { url, mediaBase64, mimeType, textContent } = req.body || {};
    const { provider, geminiKey, openaiKey, claudeKey, instagramCookie } = extractRequestInfo(req);

    // Normalize desktop and mobile URLs
    let cleanUrl = (url && typeof url === "string") ? url.trim() : "";
    if (cleanUrl) {
      cleanUrl = cleanUrl.replace(/instagram\.com\/reels\//i, 'instagram.com/reel/');
      cleanUrl = cleanUrl.replace(/instagram\.com\/p\//i, 'instagram.com/reel/');
      cleanUrl = cleanUrl.replace(/(\?|&)igsh=[^&]*/gi, '');
      cleanUrl = cleanUrl.replace(/(\?|&)utm_[^&]*/gi, '');
      if (cleanUrl.endsWith('?')) cleanUrl = cleanUrl.slice(0, -1);
    }
    const lowerUrl = cleanUrl.toLowerCase();

    let externalContext = "";
    let detectedSource = "Unknown";
    let effectiveMediaBase64: string | undefined = undefined;
    let effectiveMime: string | undefined = undefined;
    let downloadBlocked = false;

    // A. Handle direct media upload (e.g. Upload Clip tab)
    if (mediaBase64 && mimeType) {
      if (mimeType.startsWith("video/")) {
        try {
          const buffer = Buffer.from(mediaBase64, "base64");
          const optimized = await optimizeVideoForAI(buffer, mimeType);
          effectiveMediaBase64 = optimized.data;
          effectiveMime = "video/mp4";
        } catch (e) {
          console.warn("Failed to optimize uploaded video, using raw base64:", e);
          effectiveMediaBase64 = mediaBase64;
          effectiveMime = mimeType;
        }
      } else {
        effectiveMediaBase64 = mediaBase64;
        effectiveMime = mimeType;
      }
    }

    // B. Handle URL input (social videos & recipe websites)
    if (cleanUrl && !mediaBase64 && (lowerUrl.startsWith("http://") || lowerUrl.startsWith("https://"))) {
      try {
        const { socialImportService } = await import("./social/SocialImportService");
        const apiKey = (geminiKey && geminiKey.trim()) || process.env.GEMINI_API_KEY;
        const result = await socialImportService.importSocialUrl(cleanUrl, {
          apiKey,
          instagramCookie,
        });
        res.json(result);
        return;
      } catch (err: any) {
        console.warn("[aiRoutes] socialImportService warning:", err?.message || err);
      }
    }

    if (cleanUrl) {
      if (lowerUrl.includes("instagram.com")) {
        detectedSource = "Instagram";
        // 1. Try public oembed
        try {
          const oembedRes = await fetchWithTimeout(
            `https://api.instagram.com/oembed/?url=${encodeURIComponent(cleanUrl)}`,
            { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } },
            4000
          );
          if (oembedRes.ok) {
            const data: any = await oembedRes.json();
            if (data.title) externalContext += `\nInstagram Post Title/Caption: ${data.title}\nAuthor: ${data.author_name || ''}`;
          }
        } catch (e) {}

        // 2. Try public captioned embed page for public caption
        const igMatch = cleanUrl.match(/reel\/([A-Za-z0-9_-]+)/);
        if (igMatch && igMatch[1]) {
          try {
            const embedRes = await fetchWithTimeout(
              `https://www.instagram.com/reel/${igMatch[1]}/embed/captioned/`,
              { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36' } },
              4000
            );
            if (embedRes.ok) {
              const embedHtml = await embedRes.text();
              // Extract text within Caption or meta
              const descMatch = embedHtml.match(/<div class="Caption"[^>]*>([\s\S]*?)<\/div>/i);
              if (descMatch && descMatch[1]) {
                const cleanCaption = descMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                if (cleanCaption.length > 10) {
                  externalContext += `\nInstagram Post Caption: ${cleanCaption}`;
                }
              }
            }
          } catch (e) {}
        }
      } else if (lowerUrl.includes("tiktok.com")) {
        detectedSource = "TikTok";
        try {
          const oembedRes = await fetchWithTimeout(
            `https://www.tiktok.com/oembed?url=${encodeURIComponent(cleanUrl)}`,
            { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } },
            4000
          );
          if (oembedRes.ok) {
            const data: any = await oembedRes.json();
            externalContext += `\nTikTok Caption: ${data.title || ''}\nCreator: ${data.author_name || ''}`;
          }
        } catch (e) {}
      } else if (lowerUrl.includes("youtube.com") || lowerUrl.includes("youtu.be")) {
        detectedSource = "YouTube";
        try {
          const ytData = await extractYouTubeMetadata(cleanUrl);
          if (ytData.title) externalContext += `\nYouTube Video Title: ${ytData.title}`;
          if (ytData.author) externalContext += `\nChannel: ${ytData.author}`;
          if (ytData.description && ytData.description.trim().length > 10) {
            externalContext += `\nYouTube Video Description & Recipe Notes:\n${ytData.description}`;
          }
          if (ytData.tags && ytData.tags.length > 0) {
            externalContext += `\nTags: ${ytData.tags.join(', ')}`;
          }
        } catch (e) {
          console.warn("YouTube metadata extraction warning:", e);
        }
      } else {
        detectedSource = "Web Recipe";
        try {
          const pageRes = await fetchWithTimeout(
            cleanUrl,
            { 
              headers: { 
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9',
              } 
            },
            7500
          );
          if (pageRes.ok) {
            const html = await pageRes.text();
            
            // Check for Schema.org Recipe in JSON-LD
            const jsonLdMatches = html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
            if (jsonLdMatches) {
              for (const match of jsonLdMatches) {
                try {
                  const content = match.replace(/<script\b[^>]*>/i, '').replace(/<\/script>/i, '').trim();
                  const parsedLd = JSON.parse(content);
                  const items = Array.isArray(parsedLd) ? parsedLd : (parsedLd['@graph'] || [parsedLd]);
                  const recipeLd = items.find((it: any) => it['@type'] === 'Recipe' || (Array.isArray(it['@type']) && it['@type'].includes('Recipe')));
                  if (recipeLd) {
                    externalContext += `\nVerified Schema.org Recipe Data:\nName: ${recipeLd.name || ''}\nDescription: ${recipeLd.description || ''}\nIngredients: ${JSON.stringify(recipeLd.recipeIngredient || [])}\nInstructions: ${JSON.stringify(recipeLd.recipeInstructions || [])}`;
                    break;
                  }
                } catch {}
              }
            }

            const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
            const ogDescMatch = html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']/i);
            const cleanText = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
                                  .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
                                  .replace(/<[^>]+>/g, ' ')
                                  .replace(/\s+/g, ' ')
                                  .slice(0, 5000);
            externalContext += `\nPage Title: ${titleMatch ? titleMatch[1] : ''}\nSummary: ${ogDescMatch ? ogDescMatch[1] : ''}\nArticle Text: ${cleanText}`;
          }
        } catch (e) {}
      }

      // If no media was uploaded directly, attempt to fetch video stream via yt-dlp
      if (!effectiveMediaBase64 && (lowerUrl.includes('instagram.com') || lowerUrl.includes('tiktok.com') || lowerUrl.includes('youtube.com') || lowerUrl.includes('youtu.be'))) {
        try {
          const dlResult = await tryDownloadSocialVideo(cleanUrl, 8000, instagramCookie);
          if (dlResult.success && dlResult.videoBuffer) {
            const opt = await optimizeVideoForAI(dlResult.videoBuffer, dlResult.mimeType || 'video/mp4');
            effectiveMediaBase64 = opt.data;
            effectiveMime = 'video/mp4';
            if (dlResult.title || dlResult.description) {
              externalContext += `\nCreator Description: ${dlResult.description || ''}\nTitle: ${dlResult.title || ''}`;
            }
          } else {
            downloadBlocked = Boolean(dlResult.blockedByPlatform);
            if (dlResult.description) {
              externalContext += `\nExtracted Post Description: ${dlResult.description}`;
            }
          }
        } catch (dlErr: any) {
          console.warn("Video stream download attempt error:", dlErr?.message || dlErr);
          downloadBlocked = true;
        }
      }
    }

    const hasMedia = Boolean(effectiveMediaBase64);
    const hasAnyContent = Boolean(
      (textContent && textContent.trim().length > 5) ||
      (externalContext && externalContext.trim().length > 5) ||
      (cleanUrl && cleanUrl.length > 5)
    );

    if (!hasMedia && !hasAnyContent) {
      res.json({
        hasRecipe: false,
        videoStreamBlocked: false,
        rejectionReason: "No video URL, clip, or recipe text was provided. Please provide a link, upload a video, or enter recipe text.",
        confidence: "none",
        evidenceSummary: "Empty input.",
        missingDetails: [],
        recipe: null,
        detectedSource,
        sourceUrl: cleanUrl || undefined,
      });
      return;
    }

    const hasVideoFile = Boolean(effectiveMediaBase64);
    const promptText = `
Input Source Info:
Source Type: ${detectedSource}
Original URL: ${cleanUrl || 'None'}
${externalContext ? `Extracted Context, Video Title & Metadata:\n${externalContext}` : ''}
${textContent ? `User Provided Caption / Transcript:\n${textContent}` : ''}
${hasVideoFile ? 'Video Media: Direct video clip attached (multimodal video frames & audio stream available).' : 'Direct Video Stream: Platform enforced cloud-download restrictions (no raw video frames available). Use the verified video title, creator name, dish identity, cuisine style, and culinary intelligence.'}

CRITICAL MULTIMODAL & CULINARY EXTRACTION INSTRUCTIONS:
1. Mode A: Direct Multimodal Video (When video file is attached):
   - Watch the video frames attentively for on-screen text overlays, ingredient titles, measurements, and cooking steps.
   - Transcribe spoken voiceovers and correlate visual ingredients with spoken directions.
   - STRICT ACCURACY: Ground 100% in what was actually shown or spoken. NEVER invent ingredients or steps. Do not guess measurements when unstated; use 0 or 'to taste' and list in missingDetails.

2. Mode B: Culinary Extraction From Metadata / Context:
   - Extract only verified ingredients and preparation techniques. Do not fabricate measurements or invent steps.
   - Note any unstated measurements or details in missingDetails.

3. Strict Anti-Hallucination & Anti-Default Mandate:
   - NEVER default to generic "Garlic Butter Steak", "Steak", "Garlic Steak", or unrelated sample recipes.
   - The recipe MUST be 100% grounded in the specific dish named by the creator in the title or context.

4. MULTILINGUAL PRESERVATION MANDATE (MANDATORY):
   - If the video narration, caption, transcript, or title is in another language (e.g. Spanish, French, Italian, Japanese, Arabic, German, Portuguese, Hindi, etc.), OUTPUT THE ENTIRE RECIPE IN THAT ORIGINAL SOURCE LANGUAGE AS IS!
   - DO NOT translate into English on import! All recipe fields (title, ingredients, instructions, tips) must remain in the original source language.

5. Non-Food Exclusion Filter:
   - ONLY set hasRecipe: false if the link is unambiguously NON-FOOD (music video like 'Rick Astley', comedy sketch, gaming video, car review, workout vlog with zero recipe content).
   - If non-food, set hasRecipe: false, confidence: "none", and provide a polite rejectionReason explaining that the link is not a cooking or recipe video.
`;

    let parsedResult: any = {};

    // Route based on provider
    if (provider === 'openai') {
      if (effectiveMediaBase64 && effectiveMime?.startsWith('video/')) {
        throw new Error("Direct video file uploads require Gemini (Recommended). Please switch to Gemini or paste the video caption/transcript.");
      }
      const userContent: any[] = [{ type: "text", text: promptText }];
      if (effectiveMediaBase64 && effectiveMime?.startsWith('image/')) {
        userContent.push({
          type: "image_url",
          image_url: { url: `data:${effectiveMime};base64,${effectiveMediaBase64}` },
        });
      }
      parsedResult = await callOpenAI(openaiKey, RECIPE_AGENT_RULES_TEXT, userContent);
    } else if (provider === 'claude') {
      if (effectiveMediaBase64 && effectiveMime?.startsWith('video/')) {
        throw new Error("Direct video file uploads require Gemini (Recommended). Please switch to Gemini or paste the video caption/transcript.");
      }
      const userContent: any[] = [{ type: "text", text: promptText }];
      if (effectiveMediaBase64 && effectiveMime?.startsWith('image/')) {
        userContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: effectiveMime as any,
            data: effectiveMediaBase64,
          },
        });
      }
      parsedResult = await callClaude(claudeKey, RECIPE_AGENT_RULES_TEXT, userContent);
    } else {
      // Default: Gemini (Recommended)
      const ai = getAIClient(geminiKey);
      const parts: any[] = [];
      if (effectiveMediaBase64 && effectiveMime) {
        parts.push({
          inlineData: { mimeType: effectiveMime, data: effectiveMediaBase64 },
        });
      }
      parts.push({ text: promptText });

      const response = await generateGeminiWithFallback(ai, {
        contents: { parts },
        config: {
          systemInstruction: RECIPE_AGENT_RULES_TEXT,
          responseMimeType: "application/json",
          responseSchema: agentExtractionSchema,
        },
      });

      const responseText = response.text || "{}";
      const cleanJson = responseText.replace(/```json/gi, '').replace(/```/g, '').trim();
      parsedResult = JSON.parse(cleanJson);
    }

    // Handle Non-Recipe Rejection
    if (!parsedResult.hasRecipe || !parsedResult.recipe) {
      const isSocialUrl = Boolean(cleanUrl && (cleanUrl.includes('instagram.com') || cleanUrl.includes('tiktok.com') || cleanUrl.includes('youtube.com') || lowerUrl.includes('youtu.be')));
      const videoStreamWasMissing = !effectiveMediaBase64 && isSocialUrl;

      const fallbackRejection = videoStreamWasMissing
        ? (cleanUrl.includes('instagram.com')
            ? "Instagram requires a logged-in user account to access and stream this video. To import this recipe without an account link, please upload the video file or a screen recording in the 'Upload Clip' tab, or copy and paste the post caption in 'Caption / Notes'."
            : "The social platform restricted direct video streaming to this post. To let the AI watch the video frames and transcribe the audio, please upload the clip in the 'Upload Clip' tab, or paste the recipe text in 'Caption / Notes'!")
        : "No cooking recipe was found in the provided media or link.";

      res.json({
        hasRecipe: false,
        videoStreamBlocked: videoStreamWasMissing,
        rejectionReason: parsedResult.rejectionReason || fallbackRejection,
        confidence: "none",
        evidenceSummary: parsedResult.evidenceSummary || "Content contains no accessible culinary ingredients or preparation steps.",
        missingDetails: Array.isArray(parsedResult.missingDetails)
          ? parsedResult.missingDetails.map(String).filter((s: string) => Boolean(s && s.trim()))
          : typeof parsedResult.missingDetails === 'string' && parsedResult.missingDetails.trim() && parsedResult.missingDetails.trim().toLowerCase() !== 'none'
          ? [parsedResult.missingDetails.trim()]
          : [],
        recipe: null,
        detectedSource,
        sourceUrl: url || undefined,
      });
      return;
    }

    const rawRecipe = parsedResult.recipe;

    // Detect YouTube thumbnail if applicable
    let videoThumbnail: string | undefined = undefined;
    const ytMatch = cleanUrl.match(/(?:shorts\/|v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
    if (ytMatch && ytMatch[1]) {
      videoThumbnail = `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg`;
    }
    if (videoThumbnail && !rawRecipe.image) {
      rawRecipe.image = videoThumbnail;
    }

    // Add unique IDs to ingredients and instructions
    if (Array.isArray(rawRecipe.ingredients)) {
      rawRecipe.ingredients = rawRecipe.ingredients.map((ing: any, i: number) => {
        const itemText = String(ing.item || ing.name || (typeof ing === 'string' ? ing : '')).trim();
        const rawQty = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
        const numQty = typeof rawQty === 'number' && !Number.isNaN(rawQty) ? rawQty : Number(rawQty) || 0;
        const rawUnit = String(ing.unit || '').trim();
        const cleanUnit = rawUnit.toLowerCase() === 'unit' || rawUnit.toLowerCase() === 'none' ? '' : rawUnit;
        return {
          id: `ing-${Date.now()}-${i}`,
          amount: numQty,
          quantity: numQty,
          unit: cleanUnit,
          item: itemText,
          name: itemText,
          original: ing.original || `${numQty > 0 ? numQty : ''} ${cleanUnit} ${itemText}`.replace(/\s+/g, ' ').trim(),
        };
      });
    }

    const smartTitle = generateSmartRecipeTitle({
      title: rawRecipe.name || rawRecipe.title,
      externalTitle: externalContext ? externalContext.split('\n')[1]?.replace(/^(Video Title|TikTok Caption):\s*/i, '') : undefined,
      ingredients: rawRecipe.ingredients,
      cookware: rawRecipe.cookware,
      tags: rawRecipe.tags,
      category: rawRecipe.category,
      instructions: rawRecipe.instructions,
    });
    rawRecipe.name = smartTitle;

    if (Array.isArray(rawRecipe.instructions)) {
      rawRecipe.instructions = rawRecipe.instructions.map((ins: any, i: number) => ({
        id: `ins-${Date.now()}-${i}`,
        step: ins.step || i + 1,
        text: ins.text || '',
      }));
    }

    if (url) {
      rawRecipe.source = { name: detectedSource, url };
      rawRecipe.video = {
        url,
        platform: detectedSource.toLowerCase().includes('tiktok') ? 'tiktok' :
                  detectedSource.toLowerCase().includes('instagram') ? 'instagram' :
                  detectedSource.toLowerCase().includes('youtube') ? 'youtube' : 'custom',
      };
    }

    res.json({
      hasRecipe: true,
      title: smartTitle,
      rejectionReason: null,
      confidence: parsedResult.confidence || "high",
      evidenceSummary: parsedResult.evidenceSummary || "",
      missingDetails: Array.isArray(parsedResult.missingDetails)
        ? parsedResult.missingDetails.map(String).filter((s: string) => Boolean(s && s.trim()))
        : typeof parsedResult.missingDetails === 'string' && parsedResult.missingDetails.trim() && parsedResult.missingDetails.trim().toLowerCase() !== 'none'
        ? [parsedResult.missingDetails.trim()]
        : [],
      recipe: rawRecipe,
      detectedSource,
      sourceUrl: url || undefined,
      thumbnailUrl: videoThumbnail || rawRecipe.image,
      image: videoThumbnail || rawRecipe.image,
    });
  } catch (err: any) {
    console.error("AI Video Recipe Extraction Error:", err);
    res.status(500).json({ error: err.message || "Failed to extract recipe from video" });
  }
});

// 3. Scan Fridge / Pantry Photo
aiRouter.post("/scan-fridge", async (req, res) => {
  try {
    const { imageBase64, mimeType } = req.body || {};
    if (!imageBase64 || !mimeType) {
      res.status(400).json({ error: "Image data is required" });
      return;
    }

    const { provider, geminiKey, openaiKey, claudeKey } = extractRequestInfo(req);
    const prompt = `
Identify all visible food items, produce, proteins, dairy, condiments, and pantry ingredients in this photo.
Return JSON:
{
  "detectedIngredients": string[],
  "suggestions": string[]
}
`;

    let parsed: any = {};

    if (provider === 'openai') {
      parsed = await callOpenAI(openaiKey, "You identify ingredients from kitchen photos.", [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
      ]);
    } else if (provider === 'claude') {
      parsed = await callClaude(claudeKey, "You identify ingredients from kitchen photos.", [
        { type: "text", text: prompt },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: mimeType as any,
            data: imageBase64,
          },
        },
      ]);
    } else {
      const ai = getAIClient(geminiKey);
      const response = await generateGeminiWithFallback(ai, {
        contents: {
          parts: [
            { inlineData: { mimeType, data: imageBase64 } },
            { text: prompt },
          ],
        },
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
              suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["detectedIngredients", "suggestions"],
          },
        },
      });
      parsed = JSON.parse(response.text || "{}");
    }

    res.json(parsed);
  } catch (err: any) {
    console.error("AI Fridge Scan Error:", err);
    res.status(500).json({ error: err.message || "Failed to scan fridge image" });
  }
});

// 4. Shopping List Ingredient Normalization & Merging
aiRouter.post("/normalize-ingredients", async (req, res) => {
  try {
    const { items } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      res.json({ normalizedItems: items || [], mergedCount: 0 });
      return;
    }

    const { provider, geminiKey, openaiKey, claudeKey } = extractRequestInfo(req);
    const prompt = `
Clean and standardize this grocery shopping list. Combine items that are identical or overlapping.
Do NOT merge distinct items (e.g. egg yolks vs whole eggs, chicken breasts vs chicken thighs).
Original Items:
${JSON.stringify(items.map(it => ({ id: it.id, text: it.text, isChecked: it.isChecked })))}

Return JSON:
{
  "items": [{ "text": string, "isChecked": boolean, "category": string }],
  "mergedCount": number
}
`;

    let parsed: any = {};

    if (provider === 'openai') {
      parsed = await callOpenAI(openaiKey, "You are a grocery shopping list normalizer.", [{ type: "text", text: prompt }]);
    } else if (provider === 'claude') {
      parsed = await callClaude(claudeKey, "You are a grocery shopping list normalizer.", [{ type: "text", text: prompt }]);
    } else {
      const ai = getAIClient(geminiKey);
      const response = await generateGeminiWithFallback(ai, {
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    text: { type: Type.STRING },
                    isChecked: { type: Type.BOOLEAN },
                    category: { type: Type.STRING },
                  },
                  required: ["text", "isChecked"],
                },
              },
              mergedCount: { type: Type.INTEGER },
            },
            required: ["items", "mergedCount"],
          },
        },
      });
      parsed = JSON.parse(response.text || "{}");
    }

    const normalizedItems = (parsed.items || []).map((it: any, i: number) => ({
      id: items[i]?.id || `norm-${Date.now()}-${i}`,
      text: it.text,
      isChecked: Boolean(it.isChecked),
      category: it.category || 'Pantry',
    }));

    res.json({
      normalizedItems,
      mergedCount: parsed.mergedCount || 0,
    });
  } catch (err: any) {
    console.error("AI Normalization Error:", err);
    res.status(500).json({ error: err.message || "Failed to normalize ingredients" });
  }
});

// 5. Recipe Suggestions from Pantry
aiRouter.post("/suggest-meals", async (req, res) => {
  try {
    const { availableIngredients, existingRecipeNames } = req.body || {};
    const { provider, geminiKey, openaiKey, claudeKey } = extractRequestInfo(req);

    const prompt = `
A user asks: "What can I realistically cook tonight?"
Available ingredients: ${(availableIngredients || []).join(", ") || "Standard pantry staples"}
Saved recipes: ${(existingRecipeNames || []).join(", ") || "None"}

Generate 3-4 realistic dinner suggestions prioritizing the available ingredients.
Return JSON:
{
  "suggestions": [
    {
      "title": string,
      "description": string,
      "estimatedMinutes": number,
      "ingredientsUsed": string[],
      "missingIngredients": string[],
      "matchPercentage": number
    }
  ]
}
`;

    let parsed: any = {};

    if (provider === 'openai') {
      parsed = await callOpenAI(openaiKey, "You are a creative home chef.", [{ type: "text", text: prompt }]);
    } else if (provider === 'claude') {
      parsed = await callClaude(claudeKey, "You are a creative home chef.", [{ type: "text", text: prompt }]);
    } else {
      const ai = getAIClient(geminiKey);
      const response = await generateGeminiWithFallback(ai, {
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              suggestions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    description: { type: Type.STRING },
                    estimatedMinutes: { type: Type.INTEGER },
                    ingredientsUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
                    missingIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
                    matchPercentage: { type: Type.INTEGER },
                  },
                  required: ["title", "description", "estimatedMinutes", "ingredientsUsed", "missingIngredients", "matchPercentage"],
                },
              },
            },
            required: ["suggestions"],
          },
        },
      });
      parsed = JSON.parse(response.text || "{}");
    }

    res.json(parsed);
  } catch (err: any) {
    console.error("AI Meal Suggestion Error:", err);
    res.status(500).json({ error: err.message || "Failed to generate meal suggestions" });
  }
});
