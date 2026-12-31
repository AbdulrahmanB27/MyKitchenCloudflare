import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript';

// Reads the components as code and looks at every control in them
const controls = [];
for (const file of ['App.tsx', ...globSync('components/*.tsx')]) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node, label) => {
        const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
        if (opening) {
            const tag = opening.tagName.getText(source);
            const attributes = new Map(opening.attributes.properties.filter(ts.isJsxAttribute).map(a => [a.name.getText(source), a.initializer?.getText(source) ?? '']));
            if (tag === 'label') label = node;
            controls.push({ file, tag, attributes, label, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, children: ts.isJsxElement(node) ? node.children : [] });
        }
        ts.forEachChild(node, child => visit(child, label));
    };
    visit(source, null);
}

// Words, or a value like {recipe.name}. An icon alone is neither.
const hasText = (nodes) => nodes.some(function check(node) {
    if (ts.isJsxText(node)) return /[\p{L}\p{N}]/u.test(node.text);
    if (ts.isJsxElement(node)) return hasText(node.children);
    if (!ts.isJsxExpression(node) || !node.expression) return false;
    let found = false;
    const search = (part) => {
        if (ts.isJsxSelfClosingElement(part) || ts.isJsxOpeningElement(part)) return;
        if (ts.isJsxElement(part)) { found ||= hasText(part.children); return; }
        if (ts.isStringLiteral(part) || ts.isNoSubstitutionTemplateLiteral(part) || ts.isTemplateExpression(part) || ts.isPropertyAccessExpression(part) || ts.isIdentifier(part) && part.parent === node) found = true;
        ts.forEachChild(part, search);
    };
    search(node.expression);
    return found;
});
const place = (c) => `${c.file}:${c.line}`;

// GlobalTooltip turns the two others into an aria-label
const NAMES = ['aria-label', 'title', 'data-tooltip'];

test('every button has a name', () => {
    const nameless = controls.filter(c => c.tag === 'button' && !NAMES.some(name => c.attributes.has(name)) && !hasText(c.children));
    assert.deepEqual(nameless.map(place), []);
});

test('every field has a label', () => {
    const ids = new Set(controls.filter(c => c.tag === 'label' && c.attributes.has('htmlFor')).map(c => c.file + c.attributes.get('htmlFor')));
    const unlabeled = controls.filter(c => ['input', 'textarea', 'select'].includes(c.tag)
        && c.attributes.get('className') !== '"hidden"' && !c.label && !c.attributes.has('aria-label') && !ids.has(c.file + c.attributes.get('id')));
    assert.deepEqual(unlabeled.map(place), []);
});

test('every dialog goes through Dialog, which handles focus and Escape', () => {
    const own = controls.filter(c => c.file !== 'components/Dialog.tsx' && /dialog/.test(c.attributes.get('role') || ''));
    assert.deepEqual(own.map(place), []);
});
