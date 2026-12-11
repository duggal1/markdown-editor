import assert from 'node:assert/strict';
import { parseJson, parseYaml, looksLikeJson, looksLikeYaml, detectDataKind, dataKindForFile } from '../src/lib/dataFormat.ts';
import { detectRawCode } from '../src/lib/code.ts';

// ---- kind routing -----------------------------------------------------------
assert.equal(dataKindForFile('config.yaml'), 'yaml');
assert.equal(dataKindForFile('config.yml'), 'yaml');
assert.equal(dataKindForFile('data.json'), 'json');
assert.equal(dataKindForFile('notes.md'), null);
assert.equal(dataKindForFile('x', 'json'), 'json');
assert.equal(dataKindForFile('x', 'yml'), 'yaml');

// ---- JSON -------------------------------------------------------------------
assert.deepEqual(parseJson('{"a":1,"b":[true,null,"x"]}'), { a: 1, b: [true, null, 'x'] });
assert.deepEqual(parseJson('{\n // comment\n "a": 1,\n "b": 2,\n}'), { a: 1, b: 2 });
assert.deepEqual(parseJson('[1,2,]'), [1, 2]);
assert.equal(looksLikeJson('{"a":1}'), true);
assert.equal(looksLikeJson('[1,2'), false);
assert.equal(looksLikeJson('{"a":}'), false);
assert.equal(looksLikeJson('plain text'), false);
assert.throws(() => parseJson('{bad}'));

// ---- YAML detection ---------------------------------------------------------
const yamlDoc = `name: flow
version: 1
server:
  host: localhost
  ports:
    - 8080
    - 9090
features:
  - name: search
    enabled: true
  - name: share
    enabled: false`;
assert.equal(looksLikeYaml(yamlDoc), true);
assert.equal(looksLikeJson(yamlDoc), false);
assert.equal(detectDataKind(yamlDoc), 'yaml');
assert.equal(detectDataKind('{"a": 1}'), 'json');
assert.equal(detectDataKind('# Title\n\nSome prose about the project.\n\n- one\n- two'), null);
assert.equal(looksLikeYaml('- one\n- two\n- three'), false, 'markdown list only');
assert.equal(looksLikeYaml('a: 1'), false, 'single pair is prose-grade');
assert.equal(looksLikeYaml('---\ntitle: Hi\n---\n# Heading\n\nBody text here\nmore prose'), false, 'frontmatter + body stays markdown');
assert.equal(looksLikeYaml('# comment\nname: x\nage: 3\ncity: y'), true);
assert.equal(looksLikeYaml('const x = {\n  name: "flow",\n};'), false, 'JS object is not YAML by first line');

// ---- YAML parsing -----------------------------------------------------------
assert.deepEqual(parseYaml(yamlDoc), {
  name: 'flow', version: 1,
  server: { host: 'localhost', ports: [8080, 9090] },
  features: [{ name: 'search', enabled: true }, { name: 'share', enabled: false }],
});
assert.deepEqual(parseYaml('a: 1 # trailing\n# full comment\nb: two'), { a: 1, b: 'two' });
assert.deepEqual(parseYaml('- 1\n- two\n- \n- true'), [1, 'two', null, true]);
assert.deepEqual(parseYaml('nums: [1, 2.5, 0x10, 0o17]\nobj: {x: 1, y: [a, b]}'),
  { nums: [1, 2.5, 16, 15], obj: { x: 1, y: ['a', 'b'] } });
assert.deepEqual(parseYaml('a: "double \\"q\\" \\n"\nb: \'single \'\'q\'\'\'\nc: plain'), { a: 'double "q" \n', b: "single 'q'", c: 'plain' });
assert.deepEqual(parseYaml('empty:\nalso: ~\nword: null'), { empty: null, also: null, word: null });
assert.deepEqual(parseYaml('literal: |\n  line one\n  line two\nfolded: >\n  some\n  text\n\n  next para'),
  { literal: 'line one\nline two\n', folded: 'some text\nnext para\n' });
assert.deepEqual(parseYaml('strip: |-\n  x\nkeep: |+\n  y\n\n\nnext: 1'), { strip: 'x', keep: 'y\n\n\n', next: 1 });
assert.deepEqual(parseYaml('base: &base\n  x: 1\n  y: 2\nderived:\n  <<: *base\n  y: 3'),
  { base: { x: 1, y: 2 }, derived: { x: 1, y: 3 } });
assert.deepEqual(parseYaml('defaults: &def\n  adapter: postgres\n\ndb:\n  <<: *def\n  host: localhost'),
  { defaults: { adapter: 'postgres' }, db: { adapter: 'postgres', host: 'localhost' } });
assert.deepEqual(parseYaml('a: &x hello\nb: *x'), { a: 'hello', b: 'hello' });
assert.deepEqual(parseYaml('---\nfirst: 1\n---\nsecond: 2'), { first: 1 });
assert.deepEqual(parseYaml('deep:\n  - - 1\n    - 2\n  - - 3'), { deep: [[1, 2], [3]] });
assert.deepEqual(parseYaml('flow: [\n  1,\n  2,\n]'), { flow: [1, 2] });
assert.deepEqual(parseYaml('multiline: "first\n  second"\nplain: one\n  two'), { multiline: 'first second', plain: 'one two' });
assert.deepEqual(parseYaml('enabled: yes\nonoff: on'), { enabled: 'yes', onoff: 'on' }, 'YAML 1.2 core scalars stay strings');
assert.deepEqual(parseYaml('big: 12345678901234567890'), { big: '12345678901234567890' }, 'unsafe integers stay strings');
assert.deepEqual(parseYaml('? explicit\n: value\nother: 1'), { explicit: 'value', other: 1 });
assert.deepEqual(parseYaml('quoted key: 1\n"quoted: key": 2'), { 'quoted key': 1, 'quoted: key': 2 });
assert.equal(parseYaml(''), null);
assert.equal(parseYaml('# only a comment'), null);
assert.equal(parseYaml('just a scalar'), 'just a scalar');
assert.throws(() => parseYaml('a: [1, 2'), /line 1/);
assert.throws(() => parseYaml('a:\n  b: 1\n c: 2'), /line 3/, 'bad dedent surfaces');
assert.throws(() => parseYaml('a: *missing'), /unknown anchor/);
assert.deepEqual(parseDataReuseCheck(), true);
function parseDataReuseCheck() {
  const doc = parseYaml('x: &x [1, 2]\ny: *x');
  return Array.isArray(doc.y) && doc.y[0] === 1;
}

// ---- raw-code detection integration ----------------------------------------
assert.equal(detectRawCode(yamlDoc), 'yaml');
assert.equal(detectRawCode('{"name":"flow","n":1}'), 'json');
assert.equal(detectRawCode('{\n  // note\n  "a": 1,\n}'), 'json', 'JSONC paste detects as json');
assert.equal(detectRawCode('# Heading\n\nOrdinary markdown prose.\n\n- item one\n- item two'), null);
assert.equal(detectRawCode('import SwiftUI\nstruct ContentView: View { var body: some View { Text("hi") } }'), 'swift');
assert.equal(detectRawCode('const x = { name: "flow" };\nconsole.log(x);'), 'javascript');

console.log('data-format tests passed');
