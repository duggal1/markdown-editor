import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = name => readFileSync(new URL('../src/lib/' + name, import.meta.url), 'utf8');
const transpile = value => ts.transpileModule(value, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const data = { exports: {} };
runInNewContext(transpile(source('dataFormat.ts')), {
  module: data, exports: data.exports,
  require: () => { throw new Error('dataFormat must stay dependency-free'); },
});
const code = { exports: {} };
runInNewContext(transpile(source('code.ts')), {
  module: code, exports: code.exports,
  require: name => {
    if (name === './htmlPreview') return {
      looksLikeHtml: text => /^\s*(?:<!doctype html|<html\b|<p\b)/i.test(text),
    };
    if (name === './dataFormat') return data.exports;
    throw new Error('Unexpected import ' + name);
  },
});
const title = { exports: {} };
runInNewContext(transpile(source('title.ts')), {
  module: title, exports: title.exports,
  require: name => {
    if (name === './code') return code.exports;
    throw new Error('Unexpected import ' + name);
  },
});
const { inferTitle, isUntitledTitle } = title.exports;

assert.equal(inferTitle('# Investment Thesis\n\nLong body...'), 'Investment Thesis');
assert.equal(inferTitle('Introductory paragraph\n\n## Screen Studio Core Features\n\nMore text'),
  'Screen Studio Core Features', 'First Markdown header wins over prose.');
assert.equal(inferTitle('---\ntitle: draft\n---\n\n# Real Title\n\nText'), 'Real Title');
assert.equal(inferTitle('```markdown\n# Not the title\n```\n\n## Actual Title'), 'Actual Title');
assert.equal(inferTitle('My Roadmap\n==========\n\nA paragraph.'), 'My Roadmap');
assert.equal(inferTitle('## **Bold** [Plan](https://example.com) ###'), 'Bold Plan');
assert.equal(inferTitle('```swift\nfunc main() {}\n```'), 'Swift code');
assert.equal(inferTitle('import SwiftUI\n\nstruct Home: View {\n var body: some View { Text("Hello") }\n}'), 'Swift code');
assert.equal(inferTitle('fn main() {\n    println!("Hello");\n}'), 'Rust code');
assert.equal(inferTitle('def hello():\n    print("Hi")\n'), 'Python code');
assert.equal(inferTitle('{ "foo": 1, "bar": 2 }'), 'JSON data');
assert.equal(inferTitle('A plain first line\n\nMore prose.'), 'A plain first line');
assert.equal(inferTitle(' \n\n  '), 'Untitled');
assert.equal(inferTitle('/'), 'Untitled');
assert.equal(inferTitle('<!doctype html><html><head><title>Shader &amp; Studio</title></head><body></body></html>'), 'Shader & Studio');
assert.equal(inferTitle('<html><head><!-- <title>Fake</title> --><script>let x="<title>Fake</title>"</script><title>GPU &#x1F680;</title></head></html>', 'html'), 'GPU 🚀');
assert.equal(inferTitle('<html><body>Untitled HTML</body></html>', 'html'), 'HTML code');
assert.equal(inferTitle('- [ ] Ship the release'), 'Ship the release');
assert.equal(isUntitledTitle('Untitled'), true);
assert.equal(isUntitledTitle('Untitled document'), true);
assert.equal(isUntitledTitle('Quarterly Report'), false);

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
assert.match(app, /title: 'Untitled', titleAuto: true/, 'New pages must opt into automatic titles');
assert.match(app, /current\.titleAuto \|\| \(!current\.fileName && isUntitledTitle\(current\.title\)\)/);
assert.match(app, /inferTitle\(value, current\.language\)/);
assert.doesNotMatch(app, /className="private-page-title"/);
assert.match(app, /function renameDocument\(id: string, name: string\)/);
assert.match(app, /title, titleAuto: false/, 'Explicit sidebar rename must lock the name');
assert.match(app, /<motion\.button type="button" \{\.\.\.pressMotion\} className="copy-all-button"/);
assert.match(app, /editorRef\.current\?\.state\.doc\.toString\(\) \?\? current\.markdown/);
assert.match(app, /navigator\.clipboard\?\.writeText/);
assert.match(app, /document\.execCommand\('copy'\)/);
assert.match(app, /setNotice\('Entire page copied'\)/);
assert.match(css, /\.formatting-actions \.copy-all-button \{/);
assert.match(css, /\.formatting-actions \.copy-all-button > span:not\(\.pixel-huge-icon\) \{ display:none; \}/);
assert.match(css, /\.formatting-actions \.auto-markdown-button > span:not\(\.pixel-huge-icon\)/);
assert.doesNotMatch(css, /\.copy-all-button span \{ display:none; \}/, 'Mobile must never hide Copy icons');
console.log('Auto titles, manual-title protection, long-page copy and iOS toolbar checks passed.');
