type Node = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] };
export type BadgeVariant = 'neutral'|'blue'|'violet'|'purple'|'green'|'orange'|'rose'|'fuchsia'|'sky';
const CYCLE: readonly BadgeVariant[] = ['blue','green','orange','violet','sky','purple','fuchsia'];
const categorical = /^(?:status|stage|priority|category|type|industry|sector|department|role|seniority|country|region|location|source|tier|segment|risk|outcome|funding stage|company size|verified|verification|icp fit|fit|signal|tags?|level|state|decision|result)$/i;
export function badgeFor(value: string): BadgeVariant {
  const v = value.trim().toLowerCase();
  if (/^(?:error|failed|failure|invalid|rejected|blocked|critical|overdue|negative|unverified)$/.test(v)) return 'rose';
  if (/^(?:active|complete[d]?|success|passed|verified|approved|yes|true|won|healthy|ready)$/.test(v)) return 'green';
  if (/^(?:pending|in progress|high|warning|medium|review|queued|in review)$/.test(v)) return 'orange';
  if (/^(?:no|false|unknown|inactive|none|n\/a|draft|not started)$/.test(v)) return 'neutral';
  let h = 2166136261;
  for (let i=0;i<v.length;i++) h = Math.imul(h ^ v.charCodeAt(i), 16777619);
  return CYCLE[(h>>>0)%CYCLE.length];
}
function text(node: Node): string { return node.type === 'text' ? node.value || '' : (node.children || []).map(text).join(''); }
const elements = (node: Node, name: string) => (node.children || []).filter(child=>child.tagName===name);
export function rehypeTableBadges() {
  return (tree: Node) => {
    function walk(node: Node) {
      if (node.tagName === 'table') {
        const head = elements(node,'thead')[0], body = elements(node,'tbody')[0];
        const row = head && elements(head,'tr')[0];
        if (row && body) {
          const columns = elements(row,'th').map(cell=>categorical.test(text(cell).trim().replace(/[_-]+/g,' ')));
          for (const tr of elements(body,'tr')) elements(tr,'td').forEach((cell,index)=>{
            const value = text(cell).trim();
            if (!columns[index] || !value || value.length>64 || !cell.children?.every(child=>child.type==='text')) return;
            cell.children = [{type:'element',tagName:'span',properties:{className:['flow-table-badge','flow-table-badge-'+badgeFor(value)]},children:cell.children}];
          });
        }
      }
      node.children?.forEach(walk);
    }
    walk(tree);
  };
}
