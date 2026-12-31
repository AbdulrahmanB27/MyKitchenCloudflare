// The words a recipe is copied from, and ways to check that something really stands there.
// This is what keeps made-up ingredients and steps out: it doesn't rely on what the AI says about itself.

import { spellOutFractions } from "../../utils/amounts";

interface Token {
  word: string; // In a simple form, so "Tomatoes" and "tomato" are the same
  start: number; // Where it stands in the text
  end: number;
}

export interface Passage {
  text: string;
  start: number;
  end: number;
}

const DIGIT_ZEROS = [0x30, 0x660, 0x6f0, 0x966, 0x9e6, 0xe50, 0xff10]; // 0 in Latin, Arabic, Persian, Hindi, Bengali, Thai and wide digits
export const readDigits = (text: string): string => text.replace(/\p{Nd}/gu, digit => {
  const code = digit.codePointAt(0)!;
  const zero = DIGIT_ZEROS.find(z => code >= z && code < z + 10);
  return zero === undefined ? digit : String(code - zero);
});

// Lower case, without accents
const simplify = (text: string): string => readDigits(text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFC").toLowerCase());

// Cuts endings like "-s", "-ed" and "-ing". It needn't be a real word, only the same for each form.
function stem(word: string): string {
  // "الخل" and "خل", "معلقه" and "معلقة", "بصلة" and "بصل"
  if (/^[\u0600-\u06ff]+$/.test(word)) return word.length > 3 ? word.replace(/^(?:وال|بال|لل|ال)/, "").replace(/(.{3})[ةه]$/, "$1") : word;
  if (!/^[a-z]{4,}$/.test(word)) return word;
  let base = word.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
  const cut = base.replace(/(?:ed|ing)$/, "");
  if (cut !== base && cut.length >= 3) base = cut.replace(/([bdgmnprt])\1$/, "$1");
  return base.length > 3 ? base.replace(/e$/, "") : base;
}

const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

function readTokens(text: string): Token[] {
  const tokens: Token[] = [];
  const add = (piece: string, start: number) => {
    // "200g" is "200" and "g"
    for (const part of piece.matchAll(/\p{Nd}+|[^\p{Nd}]+/gu)) {
      const word = stem(simplify(part[0]));
      if (word) tokens.push({ word, start: start + part.index!, end: start + part.index! + part[0].length });
    }
  };
  for (const match of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (segmenter && NO_SPACES.test(match[0])) {
      for (const piece of segmenter.segment(match[0])) add(piece.segment, match.index! + piece.index);
    } else {
      add(match[0], match.index!);
    }
  }
  return tokens;
}

const SMALL_WORDS = new Set(("the and with for into from until then all your you this that them they its it's are has have more about over onto " +
  "les des une pour avec dans jusqu puis los las del con por para hasta der die das und mit den dem ein eine von bis gli della delle").split(" ").map(stem));

// The words that carry meaning, without numbers and small words like "the"
export const readWords = (text: string): string[] => readTokens(text)
  .map(token => token.word)
  .filter(word => !/^\p{N}+$/u.test(word) && !SMALL_WORDS.has(word) && (word.length > 2 || !/^[a-z]+$/.test(word)));

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  dozen: 12, couple: 2, half: 0.5, quarter: 0.25, third: 1 / 3, twice: 2,
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, medio: 0.5, media: 0.5, cuarto: 0.25,
  une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, demi: 0.5, demie: 0.5, due: 2, tre: 3, quattro: 4, cinque: 5, mezzo: 0.5, mezza: 0.5,
  ein: 1, eine: 1, einen: 1, zwei: 2, drei: 3, vier: 4, funf: 5, halb: 0.5, halbe: 0.5, halber: 0.5,
  um: 1, uma: 1, dois: 2, duas: 2, meia: 0.5, meio: 0.5, bir: 1, iki: 2, uc: 3, dort: 4, yarim: 0.5,
  "نصف": 0.5, "نص": 0.5, "ربع": 0.25, "ثلث": 1 / 3, "واحد": 1, "واحدة": 1, "اثنين": 2, "ثلاث": 3, "ثلاثة": 3, "اربع": 4, "اربعة": 4, "خمس": 5, "خمسة": 5,
};
const VAGUE_NUMBERS = new Set(["a", "an", "un", "una", "une", "ein", "eine", "einen", "um", "uma", "one", "uno"]);

const SCRIPTS = [/\p{Script=Latin}/gu, /\p{Script=Arabic}/gu, /\p{Script=Cyrillic}/gu, /\p{Script=Greek}/gu, /\p{Script=Hebrew}/gu, /\p{Script=Devanagari}/gu, /\p{Script=Hangul}/gu, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, /\p{Script=Thai}/gu];
const mainScript = (text: string) => {
  const counts = SCRIPTS.map(script => text.match(script)?.length ?? 0);
  return counts.indexOf(Math.max(...counts));
};
// "Whole chicken" for "دجاجة كاملة" is a translation, and no invention
export const isOtherScript = (a: string, b: string): boolean => mainScript(a) !== mainScript(b);

// Every number a text gives, in digits, fractions or words
export function readNumbers(text: string, onlyClear = false): number[] {
  const numbers: number[] = [];
  const plain = spellOutFractions(readDigits(text)).replace(/\u066b/g, ".");
  const digits = /(\d+)\s*(?:-|\s|&|and)\s*(\d+)\s*\/\s*(\d+)|(\d+)\s*\/\s*(\d+)|(\d{1,3}(?:[,.]\d{3})+(?!\d))|(\d+(?:[.,]\d+)?|\.\d+)/g;
  for (const match of plain.matchAll(digits)) {
    const [, whole, top, bottom, top2, bottom2, thousands, number] = match;
    if (bottom) numbers.push(Number(whole) + Number(top) / Number(bottom), Number(whole), Number(top) / Number(bottom));
    else if (bottom2) numbers.push(Number(top2) / Number(bottom2));
    else if (thousands) numbers.push(Number(thousands.replace(/[,.]/g, "")), Number(thousands.replace(",", ".")));
    else numbers.push(Number(number.replace(",", ".")));
  }
  // "2-4" stands for 3 too
  for (const [, from, to] of plain.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:-|–|—|to|or|bis|a|à|الى|إلى)\s*(\d+(?:[.,]\d+)?)(?!\s*\/)/gi)) {
    const [low, high] = [from, to].map(number => Number(number.replace(",", ".")));
    if (low < high && high - low <= 10) {
      numbers.push((low + high) / 2);
      for (let between = Math.ceil(low); between < high; between++) numbers.push(between);
    }
  }
  const valueOf = (word: string) => Object.hasOwn(NUMBER_WORDS, word) ? NUMBER_WORDS[word] : undefined;
  const spoken = [...simplify(text).matchAll(/\p{L}+/gu)].map(match => match[0]);
  spoken.forEach((word, i) => {
    const value = valueOf(word);
    if (value === undefined || (onlyClear && VAGUE_NUMBERS.has(word))) return;
    numbers.push(value);
    // "One and a half", "due e mezzo"
    const part = spoken.slice(i + 1, i + 4).find(next => valueOf(next) !== undefined && valueOf(next)! < 1);
    if (value >= 1 && part && /^(?:and|y|et|und|e|و)$/.test(spoken[i + 1])) numbers.push(value + valueOf(part)!);
  });
  return numbers.filter(Number.isFinite);
}

// Recipes round "1/3" to 0.33
export const hasNumber = (numbers: number[], value: number): boolean => numbers.some(number => Math.abs(number - value) <= 0.011);

export class SourceText {
  private tokens: Token[];
  private places = new Map<string, number[]>(); // Where each word stands
  private letters = ""; // Only the letters and digits, for languages without spaces
  private letterPlaces: number[] = [];

  constructor(readonly text: string) {
    this.tokens = readTokens(text);
    this.tokens.forEach((token, i) => {
      if (!this.places.has(token.word)) this.places.set(token.word, []);
      this.places.get(token.word)!.push(i);
    });
    if (NO_SPACES.test(text)) {
      for (const match of text.matchAll(/[\p{L}\p{N}]/gu)) {
        for (const letter of simplify(match[0])) {
          this.letters += letter;
          this.letterPlaces.push(match.index!);
        }
      }
    }
  }

  has(word: string): boolean {
    return this.places.has(word) || (NO_SPACES.test(word) && this.letters.includes(word));
  }

  // The part of the source that a quote was copied from. Small slips are fine: four of every five words have to stand close together.
  // When the words stand there more than once, it's the first place from "after" on.
  find(quote: string | null | undefined, after = 0): Passage | null {
    const wanted = readTokens(quote || "").map(token => token.word);
    if (wanted.length === 0) return null;

    if (this.letters && NO_SPACES.test(quote!)) {
      const letters = [...simplify(quote!)].filter(letter => /[\p{L}\p{N}]/u.test(letter)).join("");
      const at = letters.length > 1 ? this.letters.indexOf(letters) : -1;
      if (at >= 0) {
        const last = this.letterPlaces[at + letters.length - 1];
        return this.passage(this.letterPlaces[at], last + String.fromCodePoint(this.text.codePointAt(last)!).length);
      }
    }

    const starts = (this.places.get(wanted[0]) ?? []).filter(start => wanted.every((word, i) => this.tokens[start + i]?.word === word));
    if (starts.length > 0) {
      const start = starts.find(place => this.tokens[place].start >= after) ?? starts[0];
      return this.passage(this.tokens[start].start, this.tokens[start + wanted.length - 1].end);
    }
    if (wanted.filter(word => !SMALL_WORDS.has(word)).length < 3) return null;

    // Slide a window over the source and count the wanted words in it
    const distinct = new Set(wanted.filter(word => !SMALL_WORDS.has(word)));
    const needed = Math.max(2, Math.ceil(distinct.size * 0.8));
    const spots = [...distinct].flatMap(word => (this.places.get(word) ?? []).map(place => ({ word, place }))).sort((a, b) => a.place - b.place);
    const size = Math.ceil(wanted.length * 1.5) + 2;
    const inWindow = new Map<string, number>();
    let best: { count: number, from: number, to: number } | null = null;
    for (let from = 0, to = 0; to < spots.length; to++) {
      inWindow.set(spots[to].word, (inWindow.get(spots[to].word) ?? 0) + 1);
      // Also leaves out a word at the start that comes again later, so the passage is as short as it can be
      while (spots[to].place - spots[from].place >= size || inWindow.get(spots[from].word)! > 1) {
        const left = inWindow.get(spots[from].word)! - 1;
        if (left === 0) inWindow.delete(spots[from].word);
        else inWindow.set(spots[from].word, left);
        from++;
      }
      const [start, end] = [spots[from].place, spots[to].place];
      if (inWindow.size >= needed && (!best || inWindow.size > best.count || (inWindow.size === best.count && end - start < best.to - best.from))) {
        best = { count: inWindow.size, from: start, to: end };
      }
    }
    return best && this.passage(this.tokens[best.from].start, this.tokens[best.to].end);
  }

  // How many lines of the source the passages stand on
  countLines(passages: Passage[]): number {
    return new Set(passages.map(passage => this.text.lastIndexOf("\n", passage.start))).size;
  }

  private passage(start: number, end: number): Passage {
    return { text: this.text.slice(start, end), start, end };
  }
}
