// The AI services. Each person brings their own key, which comes with every request and isn't kept or logged.
// They're called over plain HTTP, so this works on Cloudflare as well as on a computer.

export type Provider = "gemini" | "openai" | "claude";

export interface AIKeys {
  picked?: Provider; // In Settings
  gemini?: string;
  openai?: string;
  claude?: string;
}

export interface AIAccess {
  provider: Provider;
  apiKey: string;
}

export interface Media {
  mimeType: string;
  data: string; // Base64
}

export interface Question {
  system: string;
  prompt: string;
  schema: object; // JSON Schema of the answer. OpenAI needs every property to be listed as required.
  media?: Media[];
  videoUrl?: string; // A YouTube address, which only Gemini can watch
  careful?: boolean; // Copying a recipe needs the better model, tidying a list doesn't
}

export type AIErrorCode = "no_key" | "bad_key" | "no_credit" | "limit" | "busy" | "timeout" | "blocked" | "place" | "cant_open" | "unreadable" | "gone" | "other";

export class AIError extends Error {
  constructor(public code: AIErrorCode, message: string, public waitSeconds?: number) {
    super(message);
  }
}

const NAMES: Record<Provider, string> = { gemini: "Gemini", openai: "OpenAI", claude: "Claude" };

// The better model first when care matters, the quick one first otherwise. The others step in when one is busy, used up
// or gone: Google counts the free limit for each model. The last name always points to Google's newest Flash model.
// Shutdown dates: https://ai.google.dev/gemini-api/docs/deprecations and https://developers.openai.com/api/docs/deprecations
const MODELS: Record<Provider, { careful: string[], quick: string[] }> = {
  gemini: {
    careful: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-flash-latest"],
    quick: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-flash-latest"],
  },
  openai: { careful: ["gpt-6-luna"], quick: ["gpt-6-luna"] },
  claude: { careful: ["claude-haiku-5-5"], quick: ["claude-haiku-5-5"] },
};

// Another model, or another try, can't help with these
const FINAL: AIErrorCode[] = ["bad_key", "no_credit", "place", "cant_open"];

// The key to use: the picked service's, or else another one the person has. Only Gemini can watch videos.
export function chooseAccess(keys: AIKeys, needs: "text" | "video" = "text"): AIAccess | null {
  const order: Provider[] = needs === "video" ? ["gemini"] : [keys.picked ?? "gemini", "gemini", "openai", "claude"];
  const provider = order.find(name => keys[name]);
  return provider ? { provider, apiKey: keys[provider]! } : null;
}

export async function askAI(access: AIAccess, question: Question): Promise<any> {
  const isVideo = Boolean(question.videoUrl) || Boolean(question.media?.some(file => !file.mimeType.startsWith("image/")));
  if (isVideo && access.provider !== "gemini") {
    throw new AIError("no_key", "Only Gemini can watch a video. Add a Gemini key in Settings, or paste the recipe's text.");
  }

  // Watching a long video can take more than a minute
  const deadline = Date.now() + (isVideo ? 180_000 : 90_000);
  const longestTry = isVideo ? 120_000 : 45_000;
  const failures: AIError[] = [];
  const attempt = async (model: string) => {
    const time = Math.min(longestTry, deadline - Date.now());
    if (time < 3000) throw new AIError("timeout", `${NAMES[access.provider]} took too long. Try again${isVideo ? ", or use a shorter clip" : ""}.`);
    return ASK[access.provider](access.apiKey, model, question, time);
  };

  const models = MODELS[access.provider][question.careful ? "careful" : "quick"];
  for (const model of models) {
    if (model === "gemini-flash-latest" && failures.some(failure => failure.code !== "gone")) break;
    for (const isRetry of [false, true]) {
      try {
        return await attempt(model);
      } catch (e: any) {
        const failure = e instanceof AIError ? e : new AIError("busy", `${NAMES[access.provider]} couldn't be reached. Try again in a minute.`);
        console.warn(`${model} failed (${failure.code}):`, e?.message || e);
        if (FINAL.includes(failure.code)) throw failure;
        failures.push(failure);
        if (failure.code !== "busy" || isRetry) break;
        await wait(1500);
      }
    }
  }

  // A limit per minute is soon over
  const pause = Math.min(...failures.map(failure => failure.code === "limit" ? failure.waitSeconds ?? Infinity : Infinity));
  if (pause <= 20 && deadline - Date.now() > pause * 1000 + 15_000) {
    await wait(pause * 1000 + 500);
    try {
      return await attempt(models[0]);
    } catch (e: any) {
      if (e instanceof AIError) failures.push(e);
    }
  }

  // Say what the person can do something about
  const most: AIErrorCode[] = ["limit", "blocked", "timeout", "unreadable", "busy"];
  throw most.map(code => failures.find(failure => failure.code === code)).find(Boolean) ?? failures[0];
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function post(name: string, url: string, headers: Record<string, string>, body: object, time: number): Promise<{ status: number, headers: Headers, text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), time);
  try {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: controller.signal });
    return { status: response.status, headers: response.headers, text: await response.text() };
  } catch (e) {
    if (controller.signal.aborted) throw new AIError("timeout", `${name} took too long. Try again in a minute.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const readJson = (text: string): any => {
  try { return JSON.parse(text); } catch { return {}; }
};

function parseAnswer(name: string, text: string | undefined): any {
  const cleaned = (text || "").replace(/```(?:json)?/gi, "").trim();
  if (!cleaned) throw new AIError("unreadable", `${name} sent an empty answer. Try again.`);
  for (const candidate of [cleaned, cleaned.slice(cleaned.indexOf("{"), cleaned.lastIndexOf("}") + 1)]) {
    try {
      const answer = JSON.parse(candidate);
      if (answer && typeof answer === "object") return answer;
    } catch { /* Try the next one */ }
  }
  throw new AIError("unreadable", `${name}'s answer couldn't be read. Try again.`);
}

const cutOff = (name: string) => new AIError("unreadable", `${name}'s answer was cut off. Try again, or import a shorter part.`);
const turnedDown = (name: string) => new AIError("blocked", `${name} wouldn't copy this. Paste the recipe's text into a new recipe instead, which works without AI.`);

// What most services' error codes mean. Each service's own cases come first.
function describeStatus(name: string, status: number, message: string, waitSeconds?: number): AIError {
  if (status === 401 || status === 403) return new AIError("bad_key", `${name} didn't accept your API key. Check it in Settings.`);
  if (status === 402) return new AIError("no_credit", `The credit on your ${name} account is used up. Add more there, or pick another service in Settings.`);
  if (status === 404) return new AIError("gone", `${name} no longer has the model this app uses.`);
  if (status === 429) return new AIError("limit", `You've reached ${name}'s limit for now. Try again in ${waitSeconds && waitSeconds > 60 ? `${Math.ceil(waitSeconds / 60)} minutes` : "a minute"}.`, waitSeconds);
  if (status >= 500) return new AIError("busy", `${name} is busy right now. Try again in a minute.`);
  return new AIError("other", `${name} turned this down: ${message.slice(0, 200) || `error ${status}`}`);
}

function describeGeminiError(status: number, body: any, hasVideoUrl: boolean): AIError {
  const error = body?.error ?? {};
  const message = String(error.message || "");
  const details: any[] = Array.isArray(error.details) ? error.details : [];
  if (/leaked|blocked|unrestricted|expired/i.test(message) && /key/i.test(message)) {
    return new AIError("bad_key", "Google has blocked this Gemini key. Make a new one in Google AI Studio and put it in Settings.");
  }
  if (status === 401 || details.some(detail => detail?.reason === "API_KEY_INVALID") || /api.?key/i.test(message)) return describeStatus("Gemini", 401, message);
  if (/location is not supported|not available in your country/i.test(message)) {
    return new AIError("place", "Google doesn't offer Gemini where this request came from. Pick another service in Settings.");
  }
  if (hasVideoUrl && (status === 400 || status === 403)) {
    return new AIError("cant_open", "Gemini can't open this video. It may be private, unlisted or age-restricted. Upload the clip or paste the recipe's text instead.");
  }
  if (status === 429) {
    const isDaily = details.some(detail => detail?.violations?.some((violation: any) => /PerDay/i.test(violation?.quotaId || "")));
    if (isDaily) return new AIError("limit", "You've used up today's free Gemini requests. They start again at midnight Pacific time.");
    const pause = parseFloat(details.find(detail => detail?.retryDelay)?.retryDelay);
    return describeStatus("Gemini", 429, message, Number.isNaN(pause) ? undefined : pause);
  }
  return describeStatus("Gemini", status, message);
}

const BLOCKED = ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "LANGUAGE"];

async function askGemini(apiKey: string, model: string, question: Question, time: number): Promise<any> {
  const { system, prompt, schema, media = [], videoUrl } = question;
  const { status, text } = await post("Gemini", `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { "x-goog-api-key": apiKey }, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{
      role: "user",
      parts: [
        ...media.map(file => ({ inlineData: { mimeType: file.mimeType, data: file.data } })),
        ...(videoUrl ? [{ fileData: { fileUri: videoUrl } }] : []),
        { text: prompt },
      ],
    }],
    // No temperature: these models are meant to run at their own, and Google is removing the setting
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: "low" } },
  }, time);

  const body = readJson(text);
  if (status !== 200) throw describeGeminiError(status, body, Boolean(videoUrl));
  const candidate = body.candidates?.[0];
  if (body.promptFeedback?.blockReason || BLOCKED.includes(candidate?.finishReason)) throw turnedDown("Gemini");
  if (candidate?.finishReason === "MAX_TOKENS") throw cutOff("Gemini");
  return parseAnswer("Gemini", candidate?.content?.parts?.filter((part: any) => !part.thought).map((part: any) => part.text || "").join(""));
}

async function askOpenAI(apiKey: string, model: string, question: Question, time: number): Promise<any> {
  const { system, prompt, schema, media = [] } = question;
  const { status, headers, text } = await post("OpenAI", "https://api.openai.com/v1/chat/completions", { Authorization: `Bearer ${apiKey}` }, {
    model,
    reasoning_effort: "low",
    messages: [
      { role: "system", content: system },
      { role: "user", content: [
        ...media.map(file => ({ type: "image_url", image_url: { url: `data:${file.mimeType};base64,${file.data}` } })),
        { type: "text", text: prompt },
      ] },
    ],
    response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema } },
  }, time);

  const body = readJson(text);
  if (status !== 200) {
    const isOutOfCredit = body.error?.code === "insufficient_quota" || body.error?.type === "insufficient_quota";
    throw describeStatus("OpenAI", isOutOfCredit ? 402 : status, String(body.error?.message || ""), Number(headers.get("retry-after")) || undefined);
  }
  const choice = body.choices?.[0];
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") throw turnedDown("OpenAI");
  if (choice?.finish_reason === "length") throw cutOff("OpenAI");
  return parseAnswer("OpenAI", choice?.message?.content);
}

async function askClaude(apiKey: string, model: string, question: Question, time: number): Promise<any> {
  const { system, prompt, schema, media = [] } = question;
  const { status, headers, text } = await post("Claude", "https://api.anthropic.com/v1/messages", { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }, {
    model,
    max_tokens: 16000,
    system,
    messages: [{ role: "user", content: [
      ...media.map(file => ({ type: "image", source: { type: "base64", media_type: file.mimeType, data: file.data } })),
      { type: "text", text: prompt },
    ] }],
    output_config: { effort: "low", format: { type: "json_schema", schema } },
  }, time);

  const body = readJson(text);
  if (status !== 200) {
    const message = String(body.error?.message || "");
    throw describeStatus("Claude", /credit balance/i.test(message) ? 402 : status, message, Number(headers.get("retry-after")) || undefined);
  }
  if (body.stop_reason === "refusal") throw turnedDown("Claude");
  if (body.stop_reason === "max_tokens") throw cutOff("Claude");
  return parseAnswer("Claude", body.content?.filter((part: any) => part.type === "text").at(-1)?.text);
}

const ASK = { gemini: askGemini, openai: askOpenAI, claude: askClaude };
