const FRACTION_CHARS: Record<string, string> = {
    '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5',
    '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8'
};

// "1½" becomes "1 1/2", and the slash some apps use in fractions becomes a normal one
export const spellOutFractions = (text: string): string =>
    text.replace(/(\d)?\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/g, (_, whole, char) => `${whole ? `${whole} ` : ''}${FRACTION_CHARS[char]}`).replace(/⁄/g, '/');

// Reads "2", "1.5", "1,5", "3/4", "1 1/2" and "1½". Anything else is 0.
export const parseAmount = (value: string | number | undefined | null): number => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (!value) return 0;
    const text = spellOutFractions(value).trim().replace(/^(\d+),(\d{1,2})$/, '$1.$2');
    const match = text.match(/^(?:(\d+(?:\.\d+)?|\.\d+)\s+)?(\d+)\s*\/\s*(\d+)/);
    if (match) {
        const denominator = Number(match[3]);
        return denominator === 0 ? 0 : Number(match[1] || 0) + Number(match[2]) / denominator;
    }
    const parsed = parseFloat(text);
    return Number.isNaN(parsed) ? 0 : parsed;
};

// Reads a length of time in minutes: "45", "45 min", "1 hr 30 min", "1h30", "1:30", "1.5 hours"
export const parseMinutes = (text: string): number | undefined => {
    const value = spellOutFractions(text).trim().toLowerCase();
    const clock = value.match(/^(\d+):(\d{2})\b/);
    if (clock) return Number(clock[1]) * 60 + Number(clock[2]);

    const number = String.raw`(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)`;
    const hours = value.match(new RegExp(`${number}\\s*h(?:ours?|rs?)?\\.?(?![a-z])`));
    const rest = hours ? value.slice(hours.index! + hours[0].length) : value;
    const minutes = rest.match(new RegExp(`${number}\\s*m(?:in(?:ute)?s?)?\\.?(?![a-z])`)) || (hours ? rest.match(/^\s*(\d+)\b/) : value.match(new RegExp(`^${number}`)));
    if (!hours && !minutes) return undefined;
    return Math.round((hours ? parseAmount(hours[1]) * 60 : 0) + (minutes ? parseAmount(minutes[1]) : 0));
};

// Reads what someone types as a recipe's time: one time, or a range like "15-20" or "1-2 hours"
export const parseTimeRange = (text: string): { min: number, max?: number } => {
    const range = text.match(/^\s*(\d+(?:[.,]\d+)?)\s*(h\w*|m\w*)?\s*(?:-|–|to)\s*(\d.*)$/i);
    if (range) {
        const max = parseMinutes(range[3]);
        const unit = range[2] || (/\d\s*h/i.test(range[3]) ? 'h' : 'm');
        const min = parseMinutes(`${range[1]}${unit}`);
        if (min !== undefined && max !== undefined) return max > min ? { min, max } : { min };
    }
    return { min: parseMinutes(text) ?? 0 };
};
