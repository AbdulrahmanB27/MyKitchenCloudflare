// Stands in for the internet, and keeps what was asked of it.
// "answers" maps a part of an address to an answer: a Response, or a function that gets the request and makes one.
export function mockInternet(t, answers) {
    const requests = [];
    t.mock.method(console, 'warn', () => {});
    t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        const request = { url: String(url), headers: new Headers(options.headers), body: options.body ? JSON.parse(options.body) : null, signal: options.signal };
        requests.push(request);
        const answer = Object.entries(answers).find(([part]) => request.url.includes(part))?.[1];
        if (!answer) return new Response('', { status: 404 });
        return typeof answer === 'function' ? answer(request, requests.filter(({ url }) => url.includes('generativelanguage')).length) : answer.clone();
    });
    return requests;
}

export const GEMINI = 'generativelanguage.googleapis.com';
export const askedGemini = (requests) => requests.filter(({ url }) => url.includes(GEMINI));
export const gemini = (answer, finishReason = 'STOP') => Response.json({ candidates: [{ finishReason, content: { parts: [{ text: typeof answer === 'string' ? answer : JSON.stringify(answer) }] } }] });
export const geminiError = (status, message, details = []) => Response.json({ error: { code: status, message, details } }, { status });

// What the AI answers about a recipe. Lines are [quote, item, amount, unit] and [quote, step].
export const reading = (ingredients = [], steps = [], more = {}) => ({
    found: ingredients.length + steps.length > 0 ? 'recipe' : 'dish_name_only', name: '', description: '', category: 'Entrees',
    prepTime: null, prepTimeQuote: null, cookTime: null, cookTimeQuote: null, servings: null, servingsUnit: null, servingsQuote: null, storageNotes: null,
    ingredients: ingredients.map(([quote, item, amount = null, unit = null]) => ({ quote, item, amount, unit, section: null })),
    steps: steps.map(([quote, text = quote]) => ({ quote, text, section: null })),
    ...more
});

export const instagram = (caption) => ({ 'instagram.com': new Response(`<html>"contextJSON":${JSON.stringify(JSON.stringify({ gql_data: { shortcode_media: { owner: { username: 'cook' }, display_url: 'https://cdn.example/photo.jpg', edge_media_to_caption: { edges: [{ node: { text: caption } }] } } } }))}</html>`) });
export const youtube = (title, description, seconds = 60) => ({
    'youtube.com/oembed': Response.json({ title, author_name: 'Cook' }),
    'youtube.com/watch': new Response(`<html><script>var data = {"shortDescription":${JSON.stringify(description)},"lengthSeconds":"${seconds}"}</script></html>`)
});

// What the AI writes down about a video or a photo, from lines like "0:12 brown the beef"
const readLine = (line) => { const [, at = null, text] = line.match(/^(\d+:\d+)?\s*(.*)$/); return { at, text }; };
export const notes = ({ said = [], written = [], shown = [] }) => ({ language: 'English', said: said.map(readLine), written: written.map(readLine), shown: shown.map(readLine) });
