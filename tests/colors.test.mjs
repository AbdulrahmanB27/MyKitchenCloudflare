import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import config from '../tailwind.config.js';

const colors = config.theme.extend.colors;
const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
};

test('button text can be read in both themes', () => {
    assert.ok(contrast(colors['forest-green'], '#ffffff') >= 4.5);
    assert.ok(contrast(colors['accent-herb'], '#000000') >= 4.5);
});

test('no white text on the light green of the dark theme', () => {
    for (const file of ['App.tsx', ...globSync('components/*.tsx')]) {
        for (const [, classes] of readFileSync(file, 'utf8').matchAll(/["']([^"'\n]*dark:bg-accent-herb[^"'\n]*)["']/g)) {
            const list = classes.split(/\s+/);
            if (!list.includes('dark:bg-accent-herb')) continue;
            assert.ok(!list.includes('dark:text-white') && (!list.includes('text-white') || list.includes('dark:text-black')), `${file}: ${classes}`);
        }
    }
});
