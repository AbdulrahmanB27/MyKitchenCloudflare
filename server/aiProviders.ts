// The AI services, called over plain HTTP so that the Cloudflare worker can use them too.

export const GEMINI_MODELS = ["gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-flash-latest"];

export interface Media {
  mimeType: string;
  data: string; // Base64
}

export type Provider = "gemini" | "openai" | "claude";

const parseJson = (text: string) => JSON.parse(text.replace(/```json/gi, "").replace(/```/g, "").trim());

// The service can't be used at all right now, so another try with the same key makes no sense
export class AIUnavailableError extends Error {}

export function describeFailure(name: string, status: number, details: string): Error {
  if (status === 429 || status === 503) return new AIUnavailableError(`${name} is busy right now, or its free limit is used up. Try again in a minute.`);
  if (status === 401 || status === 403 || /api.?key/i.test(details)) return new AIUnavailableError(`${name} didn't accept the API key. Check it in Settings.`);
  return new Error(`${name} API error (${status}): ${details.slice(0, 300)}`);
}

export async function callGemini(apiKey: string, prompt: string, options: { system?: string; media?: Media } = {}): Promise<any> {
  const { system, media } = options;
  const body = JSON.stringify({
    contents: [{ parts: [...(media ? [{ inlineData: media }] : []), { text: prompt }] }],
    generationConfig: { responseMimeType: "application/json" },
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
  });

  let lastError: any = null;
  for (const model of GEMINI_MODELS) {
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body,
      });
      if (!response.ok) throw describeFailure("Gemini", response.status, await response.text());
      const data: any = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.map((part: any) => part.text || "").join("");
      if (!text) throw new Error("Gemini sent an empty answer. Try again.");
      return parseJson(text);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

// Helper for OpenAI JSON response parsing
export async function callOpenAI(apiKey: string, systemPrompt: string, userContent: any[], model = "gpt-4o-mini") {
  if (!apiKey) {
    throw new Error("OpenAI API key is missing. Please enter your OpenAI key in Settings.");
  }

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: `${systemPrompt}\nAnswer in JSON.` },
        { role: "user", content: userContent },
      ],
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) throw describeFailure("OpenAI", response.status, await response.text());
  const data: any = await response.json();
  return parseJson(data.choices?.[0]?.message?.content || "{}");
}

// Helper for Claude JSON response parsing
export async function callClaude(apiKey: string, systemPrompt: string, userContent: any[], model = "claude-haiku-5-5") {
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

  if (!response.ok) throw describeFailure("Claude", response.status, await response.text());
  const data: any = await response.json();
  return parseJson(data.content?.find((part: any) => part.type === "text")?.text || "{}");
}

// Asks whichever service was picked in Settings, with a photo or a clip if there is one
export async function askAI(provider: Provider, apiKey: string, system: string, prompt: string, media?: Media): Promise<any> {
  if (provider === "gemini") return callGemini(apiKey, prompt, { system, media });
  if (media && !media.mimeType.startsWith("image/")) {
    throw new Error("Direct video file uploads require Gemini (Recommended). Please switch to Gemini or paste the video caption/transcript.");
  }
  if (provider === "openai") {
    return callOpenAI(apiKey, system, [
      { type: "text", text: prompt },
      ...(media ? [{ type: "image_url", image_url: { url: `data:${media.mimeType};base64,${media.data}` } }] : []),
    ]);
  }
  return callClaude(apiKey, system, [
    { type: "text", text: prompt },
    ...(media ? [{ type: "image", source: { type: "base64", media_type: media.mimeType, data: media.data } }] : []),
  ]);
}
