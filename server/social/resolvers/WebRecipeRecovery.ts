/**
 * Reads recipe websites: the recipe data most of them carry for search engines (Schema.org), and otherwise the page's text.
 */

import { readWords } from "../sourceText";

export interface ExtractedWebRecipe {
  url: string;
  name: string;
  description?: string;
  author?: string;
  prepTime?: string | number;
  cookTime?: string | number;
  recipeYield?: string | number;
  ingredients: string[];
  instructions: { text: string; section?: string }[];
  image?: string;
  pageText?: string;
  isSchemaOrg: boolean; // The page has its recipe as data
}

const SOCIAL_DOMAINS = [
  "instagram.com",
  "instagr.am",
  "tiktok.com",
  "youtube.com",
  "youtu.be",
  "facebook.com",
  "fb.watch",
  "twitter.com",
  "x.com",
  "threads.net",
  "pinterest.com",
  "snapchat.com",
];

// Links in a caption that could lead to its recipe
function findLinks(text?: string): string[] {
  const links: string[] = [];
  for (const link of text?.match(/https?:\/\/[^\s<>"'()]+/gi) ?? []) {
    try {
      const address = new URL(link.replace(/[.,;!?]+$/, ""));
      const host = address.hostname.toLowerCase();
      if (!SOCIAL_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`)) && !links.includes(address.href)) links.push(address.href);
    } catch { /* Not an address */ }
  }
  return links;
}

// The recipe page a caption links to. It has to be about the same dish, because captions also link to shops, sponsors and other recipes.
export async function findLinkedRecipe(caption: string | undefined, title: string | undefined): Promise<ExtractedWebRecipe | null> {
  const topic = new Set(readWords(`${title || ""} ${(caption || "").split("\n")[0]}`.replace(/https?:\/\/\S+/g, "")));
  for (const link of findLinks(caption).slice(0, 3)) {
    const { page } = await fetchRecipePage(link);
    if (!page?.isSchemaOrg || page.ingredients.length === 0 || page.instructions.length === 0) continue;
    const name = readWords(page.name).filter(word => !["recip", "easy", "best"].includes(word));
    if (name.filter(word => topic.has(word)).length >= Math.max(1, name.length / 2)) return page;
  }
  return null;
}

function flattenJsonLdItems(data: any): any[] {
  if (Array.isArray(data)) return data.flatMap(flattenJsonLdItems);
  if (!data || typeof data !== "object") return [];
  return [data, ...flattenJsonLdItems(data["@graph"]), ...flattenJsonLdItems(data.mainEntity)];
}

function isRecipeSchemaType(typeVal: any): boolean {
  if (typeof typeVal === "string") {
    const lower = typeVal.toLowerCase();
    return lower === "recipe" || lower.endsWith("/recipe");
  }
  if (Array.isArray(typeVal)) {
    return typeVal.some((t) => isRecipeSchemaType(t));
  }
  return false;
}

const ENTITIES: Record<string, string> = {
  quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", frac12: "½", frac14: "¼", frac34: "¾", deg: "°", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—",
  hellip: "…", eacute: "é", egrave: "è", ntilde: "ñ", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä", times: "×", bull: "•",
};
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&") // First, because some sites write "&amp;#39;"
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (all, hex, decimal) => {
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/&([a-z]+\d*);/gi, (all, name) => ENTITIES[name.toLowerCase()] ?? all)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function readSteps(data: any, section?: string): { text: string; section?: string }[] {
  if (typeof data === "string") {
    return data.replace(/<\/(?:p|li|div)>|<br\s*\/?>/gi, "\n").split(/\r?\n/).map(decodeHtmlEntities).filter(Boolean).map(text => ({ text, ...(section ? { section } : {}) }));
  }
  if (Array.isArray(data)) return data.flatMap(item => readSteps(item, section));
  if (!data || typeof data !== "object") return [];
  if (data.itemListElement) return readSteps(data.itemListElement, /section/i.test(String(data["@type"])) && data.name ? decodeHtmlEntities(String(data.name)) : section);
  return readSteps(String(data.text || data.name || ""), section);
}

const readName = (value: any): string => decodeHtmlEntities(String((Array.isArray(value) ? value[0] : value)?.name ?? (Array.isArray(value) ? value[0] : value) ?? ""));
const readImage = (value: any): string | undefined => {
  const image = Array.isArray(value) ? value[0] : value;
  const address = typeof image === "string" ? image : image?.url;
  return typeof address === "string" && /^https?:/i.test(address) ? address : undefined;
};

// Some sites leave line breaks inside their data, which isn't valid
function parseData(json: string): any {
  try {
    return JSON.parse(json);
  } catch {
    try { return JSON.parse(json.replace(/[\u0000-\u001f]+/g, " ")); } catch { return null; }
  }
}

function readPageText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|footer|nav|header|form|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(?:p|div|li|ul|ol|br|h[1-6]|tr|td|section|article)\b[^>]*>/gi, "\n")
    .split(/\n+/)
    .map(decodeHtmlEntities)
    .filter(line => line.length > 1)
    .join("\n")
    .slice(0, 60000); // The recipe often comes after a long story
}

// Some sites leave the amounts out of their data and only show them on the page. The same words with a number in front are the same line.
function restoreAmounts(ingredients: string[], html: string): string[] {
  if (ingredients.every(line => /\p{N}/u.test(line))) return ingredients;
  const letters = (line: string) => line.toLowerCase().replace(/[^\p{L}]/gu, "");
  const shown = new Map(readPageText(html).split("\n").map(line => line.replace(/^[^\p{L}\p{N}]+/u, "")).filter(line => /^\p{N}/u.test(line) && line.length < 200).map(line => [letters(line), line]));
  return ingredients.map(line => /\p{N}/u.test(line) ? line : shown.get(letters(line)) ?? line);
}

export async function fetchRecipePage(url: string): Promise<{ page?: ExtractedWebRecipe; status?: number }> {
  let html = "";
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { status: response.status };
    html = await response.text();
  } catch (e: any) {
    console.warn(`Couldn't read ${new URL(url).hostname}:`, e?.message || e);
    return {};
  }

  const meta = (name: string) => {
    const tag = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, "i"))?.[0];
    return decodeHtmlEntities(tag?.match(/content=(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(Boolean) ?? "");
  };
  const title = meta("og:title") || decodeHtmlEntities(html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ?? "");
  const image = readImage(meta("og:image"));

  for (const [, json] of html.matchAll(/<script\b[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    const data = flattenJsonLdItems(parseData(json.trim())).find(item => isRecipeSchemaType(item["@type"]));
    if (!data) continue;
    const ingredients = [data.recipeIngredient ?? data.ingredients ?? []].flat().map((line: any) => decodeHtmlEntities(String(line))).filter(Boolean);
    const instructions = readSteps(data.recipeInstructions);
    if (ingredients.length === 0 && instructions.length === 0) continue;
    return {
      page: {
        url,
        name: decodeHtmlEntities(String(data.name || "")) || title || "Web recipe",
        description: data.description ? decodeHtmlEntities(String(data.description)) : undefined,
        author: readName(data.author) || undefined,
        prepTime: data.prepTime,
        cookTime: data.cookTime,
        // ["6", "6 servings"]
        recipeYield: [data.recipeYield ?? []].flat().map(String).sort((a, b) => b.length - a.length)[0],
        ingredients: restoreAmounts(ingredients, html),
        instructions,
        image: readImage(data.image) ?? image,
        pageText: ingredients.length === 0 || instructions.length === 0 ? readPageText(html) : undefined,
        isSchemaOrg: true,
      },
    };
  }

  const pageText = readPageText(html);
  if (pageText.length < 150) return {};
  return { page: { url, name: title || "Web recipe", ingredients: [], instructions: [], image, pageText, isSchemaOrg: false } };
}
