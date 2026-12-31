/**
 * Utilities for extracting, cleaning, and automatically generating smart culinary titles
 * for imported social media and video recipes.
 */

const GENERIC_TITLE_PATTERNS = [
  /^extracted\s*recipe$/i,
  /^imported\s*recipe$/i,
  /^social\s*recipe$/i,
  /^youtube\s*recipe$/i,
  /^instagram\s*recipe$/i,
  /^tiktok\s*recipe$/i,
  /^untitled(\s*recipe)?$/i,
  /^recipe$/i,
  /^recipes$/i,
  /^food$/i,
  /^dish$/i,
  /^cooking$/i,
  /^quick\s*(food|dish|recipe)$/i,
  /^delicious\s*(food|dish|recipe)$/i,
  /^new\s*recipe$/i,
  /^clip\s*recipe$/i,
  /^video\s*recipe$/i,
  /^my\s*recipe$/i,
  /^easy\s*recipe$/i,
  /^tasty\s*recipe$/i,
  /^home\s*cooking$/i,
  /^secret\s*recipe$/i,
  /^food\s*hack$/i,
  /^kitchen\s*hack$/i,
  /^viral\s*(recipe|food|hack)$/i,
  /^(watch|wait)\s+(until|till)\s+the\s+end/i,
  /^(you\s+won'?t\s+believe|can'?t\s+stop\s+making|must\s+try|try\s+this|so\s+good|best\s+thing\s+ever)/i,
  /^(my\s+family\s+loved|my\s+kids\s+loved|save\s+this|tiktok\s+made\s+me)/i,
  /^(what\s+i\s+eat\s+in\s+a\s+day|how\s+to\s+lose|easy\s+dinner\s+idea)/i,
];

/**
 * Checks whether a title is missing, whitespace-only, or a generic placeholder.
 */
export function isGenericRecipeTitle(title?: string | null): boolean {
  if (!title || typeof title !== "string") return true;
  const trimmed = title.trim();
  if (trimmed.length < 2) return true;
  return GENERIC_TITLE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * Cleans a social media post title (e.g. removes hashtags, channel suffixes, emoji spam)
 */
export function cleanSocialPostTitle(rawTitle?: string | null): string {
  if (!rawTitle || typeof rawTitle !== "string") return "";

  let cleaned = rawTitle
    // Remove YouTube suffixes like " - YouTube" or "| Channel Name"
    .replace(/\s*[-–—|]\s*(YouTube|TikTok|Instagram|Tasty|Shorts).*$/i, "")
    // Remove hashtags like #shorts #cooking #fyp #recipe
    .replace(/#[\w\d_-]+/g, "")
    // Remove URL links if present
    .replace(/https?:\/\/\S+/g, "")
    // Remove repeated punctuation and symbols
    .replace(/[[\](){}]/g, "")
    // Replace multiple spaces with a single space
    .replace(/\s+/g, " ")
    .trim();

  // If the title begins with "How to Make" or "How to Cook", clean it into the dish name
  cleaned = cleaned.replace(/^how\s+to\s+(make|cook|prepare|bake)\s+/i, "");

  // Capitalize first letter of each significant word if all lowercase or all uppercase
  if (cleaned.length > 0 && (cleaned === cleaned.toLowerCase() || cleaned === cleaned.toUpperCase())) {
    cleaned = cleaned
      .split(" ")
      .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : ""))
      .join(" ");
  }

  return cleaned.trim();
}

const COMMON_SEASONINGS = new Set([
  "salt",
  "black pepper",
  "pepper",
  "white pepper",
  "water",
  "ice",
  "cooking spray",
  "oil",
  "olive oil",
  "vegetable oil",
  "canola oil",
  "neutral oil",
  "butter",
  "flour",
  "sugar",
  "kosher salt",
  "sea salt",
]);

const DISH_FORM_PATTERNS: Array<{ match: RegExp; label: string }> = [
  { match: /hash\s*browns?/i, label: "Hash Browns" },
  { match: /pasta|spaghetti|fettuccine|penne|rigatoni|linguine|macaroni/i, label: "Pasta" },
  { match: /noodles|ramen|udon|pad\s*thai|chow\s*mein/i, label: "Noodles" },
  { match: /soup|chowder|bisque|broth/i, label: "Soup" },
  { match: /stew|chili|goulash/i, label: "Stew" },
  { match: /tacos?|taquitos?/i, label: "Tacos" },
  { match: /burritos?|quesadillas?|enchiladas?/i, label: "Burrito" },
  { match: /sandwiches?|sandwich|panini|burger|sliders?/i, label: "Sandwich" },
  { match: /toast|crostini|bruschetta/i, label: "Toast" },
  { match: /salad|slaw/i, label: "Salad" },
  { match: /pizza|flatbread/i, label: "Pizza" },
  { match: /curry|tikka\s*masala/i, label: "Curry" },
  { match: /congee|porridge/i, label: "Congee" },
  { match: /fried\s*rice|risotto|rice\s*bowl/i, label: "Rice Bowl" },
  { match: /smoothie|shake|frappe/i, label: "Smoothie" },
  { match: /cookies?|biscuit/i, label: "Cookies" },
  { match: /cake|brownies?|cupcake/i, label: "Cake" },
  { match: /wings?|tenders?|nuggets?|bites/i, label: "Bites" },
  { match: /casserole|bake|gratin/i, label: "Bake" },
  { match: /stir\s*fry/i, label: "Stir-Fry" },
  { match: /dip|spread|salsa|guacamole/i, label: "Dip" },
];

/**
 * Automatically synthesizes a descriptive culinary title based on available recipe attributes.
 */
export function generateSmartRecipeTitle(params: {
  title?: string | null;
  externalTitle?: string | null;
  ingredients?: Array<{ item?: string; name?: string; original?: string }>;
  cookware?: string[];
  tags?: string[];
  category?: string;
  instructions?: Array<{ text?: string }>;
}): string {
  const { title, externalTitle, ingredients, cookware, tags, category, instructions } = params;

  // 1. If explicit title exists and is not generic, clean and use it
  if (title && !isGenericRecipeTitle(title)) {
    const cleaned = cleanSocialPostTitle(title);
    if (cleaned.length >= 3 && !isGenericRecipeTitle(cleaned)) {
      return cleaned;
    }
  }

  // 2. If external title (from YouTube oEmbed, post caption, etc.) is available
  if (externalTitle && !isGenericRecipeTitle(externalTitle)) {
    const cleaned = cleanSocialPostTitle(externalTitle);
    if (cleaned.length >= 3 && !isGenericRecipeTitle(cleaned)) {
      return cleaned;
    }
  }

  // 3. Synthesize title from primary ingredients, cooking technique, and dish form
  const mainIngredients: string[] = [];
  if (Array.isArray(ingredients)) {
    for (const ing of ingredients) {
      const rawName = (ing.item || ing.name || ing.original || "").trim();
      if (!rawName) continue;
      const lower = rawName.toLowerCase();
      // Skip generic seasonings
      if (COMMON_SEASONINGS.has(lower)) continue;

      // Clean descriptive words from ingredient (e.g. "grated potatoes" -> "Potatoes")
      const cleanedIng = rawName
        .replace(/^(grated|shredded|chopped|diced|sliced|minced|fresh|cooked|raw|boneless|skinless)\s+/i, "")
        .replace(/\s+(cut|cubed|beaten)$/i, "")
        .trim();

      const capitalized = cleanedIng ? cleanedIng.charAt(0).toUpperCase() + cleanedIng.slice(1) : "";
      if (capitalized && !mainIngredients.includes(capitalized)) {
        mainIngredients.push(capitalized);
      }
      if (mainIngredients.length >= 2) break;
    }
  }

  // Determine cooking technique
  const cookwareList = (cookware || []).map((c) => c.toLowerCase());
  const tagList = (tags || []).map((t) => t.toLowerCase());
  const instructionsText = Array.isArray(instructions)
    ? instructions.map((i) => i.text || "").join(" ").toLowerCase()
    : "";

  let technique = "";
  if (
    cookwareList.some((c) => c.includes("air fryer")) ||
    tagList.some((t) => t.includes("air fryer")) ||
    instructionsText.includes("air fry")
  ) {
    technique = "Air-Fried";
  } else if (
    cookwareList.some((c) => c.includes("grill")) ||
    tagList.some((t) => t.includes("grilled")) ||
    instructionsText.includes("grill")
  ) {
    technique = "Grilled";
  } else if (
    cookwareList.some((c) => c.includes("oven") || c.includes("baking")) ||
    tagList.some((t) => t.includes("baked")) ||
    instructionsText.includes("bake") ||
    instructionsText.includes("roast")
  ) {
    technique = "Baked";
  } else if (
    cookwareList.some((c) => c.includes("skillet") || c.includes("pan") || c.includes("wok")) ||
    tagList.some((t) => t.includes("pan-fried")) ||
    instructionsText.includes("sear") ||
    instructionsText.includes("saute")
  ) {
    technique = "Pan-Seared";
  } else if (
    cookwareList.some((c) => c.includes("pot") || c.includes("instant pot") || c.includes("slow cooker")) ||
    instructionsText.includes("slow cook") ||
    instructionsText.includes("simmer")
  ) {
    technique = "Slow-Cooked";
  }

  // Detect specific dish form (e.g. Hash Browns, Pasta, Soup, etc.)
  let dishForm = "";
  const allContextText = `${(externalTitle || "")} ${(title || "")} ${instructionsText} ${(tags || []).join(" ")}`;
  for (const item of DISH_FORM_PATTERNS) {
    if (item.match.test(allContextText)) {
      dishForm = item.label;
      break;
    }
  }

  // If we have key ingredients
  if (mainIngredients.length > 0) {
    const ingredientsLabel = mainIngredients.join(" & ");
    if (dishForm) {
      return technique ? `${technique} ${ingredientsLabel} ${dishForm}` : `${ingredientsLabel} ${dishForm}`;
    }
    if (technique) {
      return `${technique} ${ingredientsLabel}`;
    }
    return `Homemade ${ingredientsLabel}`;
  }

  // If dish form detected without specific parsed ingredients
  if (dishForm) {
    return technique ? `${technique} ${dishForm}` : `Chef's ${dishForm}`;
  }

  // 4. Fallback based on category
  const safeCategory = category && category !== "Entrees" ? category : "Entree";
  return `Chef's Special ${safeCategory}`;
}
