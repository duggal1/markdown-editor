import assert from 'node:assert/strict';
import {compileArchitecture,layoutArchitecture} from '../src/lib/architecture.ts';
const fence='\x60\x60\x60';
const graph=compileArchitecture(['## Repository structure',fence,'packages/','  catalog/         # canonical types','  retrieval/       # ranking','    index.ts','skills/','  SKILL.md',fence,'## Data flow','Client → API → DB','DB → Client'].join('\n'));
const node=label=>graph.nodes.find(n=>n.label===label);
assert.ok(node('catalog/'));
assert.equal(node('catalog/').detail,'canonical types');
assert.ok(graph.edges.some(e=>e.from===node('packages/').id&&e.to===node('catalog/').id&&e.kind==='contains'));
assert.ok(graph.edges.some(e=>e.from===node('Client').id&&e.to===node('API').id&&e.kind==='flow'));
assert.ok(graph.edges.some(e=>e.from===node('DB').id&&e.to===node('Client').id&&e.kind==='flow'));
assert.equal(graph.nodes.filter(n=>n.label==='Client').length,1);
const nested=compileArchitecture('## Services\n- API\n  - Auth\n- Storage');
assert.equal(nested.edges.filter(e=>e.kind==='contains').length,3);
assert.equal(compileArchitecture(fence+'python\nx = 1\n    print(x)\n'+fence).nodes.length,0);
assert.equal(compileArchitecture('ordinary prose only').nodes.length,0);
const large=compileArchitecture(Array.from({length:500},(_,i)=>'- Node '+i).join('\n'));
assert.equal(large.nodes.length,240);assert.equal(large.truncated,true);
const layout=layoutArchitecture(graph);assert.equal(layout.nodes.length,graph.nodes.length);
for(const n of layout.nodes) assert.ok(n.x>=0&&n.y>=0&&n.x+n.width<=layout.width&&n.y+n.height<=layout.height);
console.log('Architecture tree, nesting, source labels, explicit flows, cycles and bounded layout passed.');

import {architectureColors, ARCHITECTURE_INKS, sketchOutline, architectureConnector} from '../src/lib/architectureStyle.ts';
for (const accent of Object.keys(ARCHITECTURE_INKS)) {
  for (const count of [0,1,2,3,10,11,100]) {
    const colors=architectureColors(count,accent);
    assert.equal(colors.length,count);
    assert.equal(colors.filter(c=>c===ARCHITECTURE_INKS[accent]).length,count?Math.max(1,Math.round(count*.3)):0);
    assert.deepEqual(colors,architectureColors(count,accent));
    if(count>=10) assert.ok(new Set(colors).size>=6);
  }
  assert.equal(new Set(architectureColors(10,accent,true)).size,1);
}
assert.notDeepEqual(architectureColors(12,'orange'),architectureColors(12,'blue'));
assert.match(sketchOutline(0,0,120,50),/Q/);
assert.doesNotMatch(sketchOutline(0,0,120,50),/NaN|Infinity/);
assert.match(architectureConnector(30,20,10,50,100),/^M 30 20[\s\S]*L 50 100$/);
console.log('Accent distribution, deterministic rounded geometry and curved connector endpoints passed.');

assert.notEqual(sketchOutline(0,0,120,50), sketchOutline(0,0,120,50,1));
assert.equal(sketchOutline(0,0,120,50,1), sketchOutline(0,0,120,50,1));

import {diagramDisplaySize, diagramTint} from '../src/lib/architectureStyle.ts';
import {parseRepositoryTree} from '../src/lib/repositoryTree.ts';
assert.deepEqual(diagramDisplaySize('0 0 300 1600'), {width:330,height:1760});
assert.deepEqual(diagramDisplaySize('0 0 1600 300'), {width:1760,height:330});
assert.deepEqual(diagramDisplaySize('-10 -10 100 100'), {width:110,height:110});
assert.equal(diagramDisplaySize('0 0 0 200'),null);
assert.equal(diagramDisplaySize('bogus'),null);
assert.equal(diagramDisplaySize('0 0 12000 200').width,6000);
assert.equal(diagramTint('#2563eb','dark'),'#0d1525');
assert.notEqual(diagramTint('#2563eb','dark'),diagramTint('#9333ea','dark'));
const repoTree = parseRepositoryTree('luna/\n├── apps/\n│   ├── browser/\n│   └── main.ts\n│\n└── README.md','text');
assert.equal(repoTree.length,6);
assert.equal(repoTree[2].folder,true);
assert.equal(repoTree[3].name,'main.ts');
assert.equal(repoTree[4].blank,true);
assert.equal(parseRepositoryTree('luna/\n├── apps/\n└── main.ts','typescript'),null);
assert.equal(parseRepositoryTree('a\nb\nc','text'),null);
assert.equal(parseRepositoryTree('luna/\n├── apps/\n└── main.ts\nordinary text','text'),null);
console.log('Native diagram dimensions, tint, and source-backed repository tree tests passed.');
