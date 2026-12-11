import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, DragOverlay, PointerSensor, KeyboardSensor, useSensor, useSensors, useDraggable, useDroppable, pointerWithin, closestCenter, type DragEndEvent, type DragOverEvent, type CollisionDetection } from '@dnd-kit/core';
import { Icon, SuppliedIcon } from './Icons';
import { fileKind } from '../lib/fileKind';
import type { FlowDocument, Folder, Workspace } from '../lib/store';
import type { SearchHit } from '../lib/searchIndex';
import { WORKSPACE_ROOT as ROOT, readClosedTree, writeClosedTree, toggleTreeNode, expandTreeNodes, pageRevealPath } from '../lib/treeDisclosure';
import './workspace-tree.css';
import { isScopedPlanner, type PlannerKind } from '../lib/planner';

type Props = {
  workspaces: Workspace[]; folders: Folder[]; documents: FlowDocument[]; allDocuments: FlowDocument[];
  activeId: string; activeWorkspaceId: string; selectedFolderId: string | null; search: string; searchHits: SearchHit[];
  searchPending: boolean; newFolderId: string | null; reveal: { id: string } | null;
  onRevealHandled: (request: { id: string }) => void;
  onOpen: (id: string) => void;
  onOpenPlanner: (kind: PlannerKind, workspaceId: string, folderId?: string) => void;
  onSelectFolder: (id: string | null) => void;
  onNewPageInSelection: () => void;
  onNewDocument: (workspaceId: string, folderId?: string, parentId?: string) => void;
  onNewFolder: (workspaceId: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onRenameDocument: (id: string, name: string) => void;
  onDuplicateDocument: (id: string) => void;
  onTogglePin: (id: string, planner?: { kind: PlannerKind; workspaceId: string; folderId?: string }) => void;
  onMovePage: (id: string, parentId?: string, folderId?: string) => void;
  onDeleteFolder: (id: string) => void;
  onDeleteDocument: (id: string) => void;
};
type Menu = { id: string; kind: 'page' | 'folder'; x: number; y: number };
type Destination = { parentId?: string; folderId?: string };
const collision: CollisionDetection = args => {
  if (!args.pointerCoordinates) return closestCenter(args);
  const hits = pointerWithin(args);
  if (hits.length) return hits;
  const p = args.pointerCoordinates;
  const near = args.droppableContainers.filter(container => {
    const r = args.droppableRects.get(container.id);
    return r && p.x >= r.left - 5 && p.x <= r.right + 5 && p.y >= r.top - 4 && p.y <= r.bottom + 4;
  });
  return near.length ? closestCenter({ ...args, droppableContainers: near }) : [];
};
function DropRow({ id, destination, className, style, children, disabled = false }: {
  id: string; destination: Destination; className: string; style?: CSSProperties; children: ReactNode; disabled?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: 'target:' + id, data: destination, disabled });
  return <div ref={setNodeRef} className={className + (isOver ? ' is-drop' : '')} style={style}>{children}</div>;
}
function DragLabel({ doc, onOpen, pinned = false, active = false }: { doc: FlowDocument; onOpen: (id: string) => void; pinned?: boolean; active?: boolean }) {
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: (pinned ? 'pinned:' : 'page:') + doc.id, data: { docId: doc.id } });
  return <button ref={setNodeRef} type="button" className={(pinned ? 'pinned-page-open' : 'filetree-label') + ' flow-drag-label' + (isDragging ? ' is-dragging' : '')}
    onClick={() => onOpen(doc.id)} title={doc.title} aria-current={active ? 'page' : undefined} {...attributes} {...listeners}>
    {pinned && <FileGlyph doc={doc}/>}<span>{doc.title || 'Untitled'}</span>
  </button>;
}
function FileGlyph({ doc }: { doc: FlowDocument }) {
  const kind = fileKind(doc);
  if (kind === 'markdown' || kind === 'binary') return <TreeGlyph kind="file"/>;
  const paths = {
    csv: 'M3 2h6l4 4v8H3z M9 2v4h4 M5 8h6M5 10h6M5 12h6',
    excel: 'M3 2h6l4 4v8H3z M9 2v4h4 M5 8l4 4m0-4-4 4',
    html: 'M3 2h6l4 4v8H3z M9 2v4h4 M6 8l-2 2 2 2m4-4 2 2-2 2',
    image: 'M2 3h12v10H2z M2 11l4-4 3 3 2-2 3 3 M10 5h.1',
    pdf: 'M3 2h6l4 4v8H3z M9 2v4h4 M5 9h6m-6 2h4',
    json: 'M6.5 2.5C5 2.5 4.2 3.4 4.2 5v2.1c0 .9-.6 1.4-1.7 1.4 1.1 0 1.7.5 1.7 1.4V12c0 1.6.8 2.5 2.3 2.5 M9.5 2.5c1.5 0 2.3.9 2.3 2.5v2.1c0 .9.6 1.4 1.7 1.4-1.1 0-1.7.5-1.7 1.4V12c0 1.6-.8 2.5-2.3 2.5',
    yaml: 'M6.5 3.5h7M6.5 8h7M6.5 12.5h7 M2.8 3.5h.1M2.8 8h.1M2.8 12.5h.1',
    code: 'M3 2h6l4 4v8H3z M9 2v4h4 M5 8l-1.5 2L5 12m6-4 1.5 2L11 12 M9 7l-2 6'
  };
  return <svg className={'workspace-glyph flow-file-glyph kind-'+kind} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]}/></svg>;
}

// Purpose-drawn 16px navigation glyphs, separate from the general icon system.
function TreeGlyph({ kind, open = false }: { kind: 'file' | 'folder'; open?: boolean }) {
  return <svg className="workspace-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {kind === 'file' ? <>
      <path d="M4.5 2.25h4.3l3 3v7.1a1.4 1.4 0 0 1-1.4 1.4H4.5a1.4 1.4 0 0 1-1.4-1.4v-8.7a1.4 1.4 0 0 1 1.4-1.4Z"/>
      <path d="M8.75 2.5v2.1a.75.75 0 0 0 .75.75h2.05"/>
    </> : open ? <>
      <path d="M1.75 6.2V4.3a1.3 1.3 0 0 1 1.3-1.3H6l1.5 1.5h5.25a1.5 1.5 0 0 1 1.5 1.5v.35"/>
      <path d="M3.2 6.5h10.05a1 1 0 0 1 .96 1.3l-1.4 4.5a1.35 1.35 0 0 1-1.28.95H3a1.25 1.25 0 0 1-1.2-1.6l1.4-5.15Z"/>
    </> : <path d="M1.75 4.3A1.3 1.3 0 0 1 3.05 3H6l1.5 1.5h5.25a1.5 1.5 0 0 1 1.5 1.5v5.75a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5Z"/>}
  </svg>;
}

function Rename({ title, onSave, onCancel }: { title: string; onSave: (s: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { input.current?.scrollIntoView({ block: 'nearest' }); input.current?.focus(); input.current?.select(); }, []);
  function finish(save: boolean) {
    if (done.current) return;
    done.current = true;
    if (save && value.trim()) onSave(value.trim());
    else onCancel();
  }
  return <input ref={input} className="filetree-rename" aria-label="Rename" value={value} maxLength={160}
    onChange={e => setValue(e.target.value)} onBlur={() => finish(true)}
    onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish(e.key === 'Enter'); } }} />;
}
function WorkspaceTree({
  workspaces, folders, documents, allDocuments, activeId, activeWorkspaceId, selectedFolderId, search, searchHits, searchPending, newFolderId, reveal, onRevealHandled,
  onOpen, onSelectFolder, onNewPageInSelection, onNewDocument, onNewFolder, onRenameFolder, onRenameDocument, onDuplicateDocument, onTogglePin, onMovePage, onDeleteFolder, onDeleteDocument,
}: Props) {
  const [closed, setClosed] = useState<Set<string>>(() => readClosedTree());
  const closedRef = useRef(closed);
  const lastReveal = useRef<typeof reveal>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 3 } }), useSensor(KeyboardSensor));
  const byId = useMemo(() => new Map(documents.map(doc => [doc.id, doc])), [documents]);
  const allById = useMemo(() => new Map(allDocuments.map(doc => [doc.id, doc])), [allDocuments]);
  const invalidTargets = useMemo(() => {
    const invalid = new Set<string>();
    if (!moving) return invalid;
    invalid.add(moving);
    for (const doc of allDocuments) {
      const seen = new Set<string>();
      let id = doc.parentId;
      while (id && !seen.has(id)) { if (id === moving) { invalid.add(doc.id); break; } seen.add(id); id = allById.get(id)?.parentId; }
    }
    return invalid;
  }, [moving, allDocuments, allById]);
  const pinned = useMemo(() => allDocuments.filter(doc => Number.isFinite(doc.pinnedAt) && (doc.pinnedAt ?? 0) > 0 && !doc.plannerKind)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || a.id.localeCompare(b.id)), [allDocuments]);
  const folderNames = useMemo(() => new Map(folders.map(folder => [folder.id, folder.name])), [folders]);
  const hitsById = useMemo(() => new Map(searchHits.map(hit => [hit.id, hit])), [searchHits]);
  const folderIds = useMemo(() => new Set(folders.map(folder => folder.id)), [folders]);
  const tree = useMemo(() => {
    const children = new Map<string, FlowDocument[]>();
    const roots: FlowDocument[] = [];
    for (const doc of documents) {
      if (isScopedPlanner(doc)) continue;
      let parent = doc.parentId ? byId.get(doc.parentId) : undefined;
      // Invalid or cyclic imported parent links become visible roots instead of disappearing.
      const seen = new Set([doc.id]);
      let ancestor = parent;
      while (ancestor) {
        if (seen.has(ancestor.id)) { parent = undefined; break; }
        seen.add(ancestor.id);
        ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
      }
      const key = parent?.id || (doc.folderId && folderIds.has(doc.folderId) ? 'folder:' + doc.folderId : '');
      if (!key) roots.push(doc);
      else { const list = children.get(key) || []; list.push(doc); children.set(key, list); }
    }
    // Input order is stable creation order. Never promote a branch on open/edit.
    const topLevelFolders = [...folders].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return { children, roots, topLevelFolders };
  }, [documents, byId, folderIds, folders]);
  const defaultWorkspace = workspaces.some(ws => ws.id === activeWorkspaceId) ? activeWorkspaceId : workspaces[0]?.id || '';
  const searching = !!search.trim();
  const updateClosed = useCallback((update: (old: Set<string>) => Set<string>) => {
    const next = update(closedRef.current);
    if (next === closedRef.current) return;
    closedRef.current = next;
    // Write during the interaction so an immediate refresh cannot lose it.
    writeClosedTree(next);
    setClosed(next);
  }, []);
  const toggle = (id: string) => updateClosed(old => toggleTreeNode(old, id));
  const expand = useCallback((id: string) => updateClosed(old => expandTreeNodes(old, [id])), [updateClosed]);
  useEffect(() => {
    if (newFolderId) { setEditing(newFolderId); expand(newFolderId); }
  }, [newFolderId, expand]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: PointerEvent) => { if (!(e.target instanceof Element) || !e.target.closest('.filetree-menu,.filetree-more')) setMenu(null); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    const scroll = () => setMenu(null);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', scroll);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); window.removeEventListener('resize', scroll); };
  }, [menu]);
  useLayoutEffect(() => {
    // Startup restores activeId without a reveal request. A completed request
    // is consumed once; edits, search results and title changes cannot reopen it.
    if (!reveal || lastReveal.current === reveal) return;
    const path = pageRevealPath(reveal.id, allById, folderIds);
    if (!path) return;
    lastReveal.current = reveal;
    updateClosed(old => expandTreeNodes(old, path));
    onRevealHandled(reveal);
  }, [reveal, allById, folderIds, updateClosed, onRevealHandled]);
  function openMenu(e: MouseEvent<HTMLButtonElement>, id: string, kind: Menu['kind']) {
    const rect = e.currentTarget.getBoundingClientRect();
    setMenu(old => old?.id === id ? null : { id, kind, x: Math.max(8, Math.min(rect.left, innerWidth - 208)),
      y: Math.max(8, Math.min(rect.bottom + 4, innerHeight - 220)) });
  }
  useEffect(() => {
    if (!moving || !hoverTarget || !closedRef.current.has(hoverTarget)) return;
    const timer = window.setTimeout(() => expand(hoverTarget), 420);
    return () => window.clearTimeout(timer);
  }, [moving, hoverTarget, expand]);
  function dragOver(event: DragOverEvent) {
    const target = event.over?.data.current as Destination | undefined;
    setHoverTarget(target ? target.parentId || target.folderId || ROOT : null);
  }
  function dropped(event: DragEndEvent) {
    setMoving(null); setHoverTarget(null);
    const id = String(event.active.data.current?.docId || '');
    const destination = event.over?.data.current as Destination | undefined;
    if (!id || !destination || destination.parentId === id) return;
    const { parentId, folderId } = destination;
    let ancestor = parentId;
    const seen = new Set([id]);
    while (ancestor) {
      if (seen.has(ancestor)) return;
      seen.add(ancestor);
      ancestor = allById.get(ancestor)?.parentId;
    }
    onMovePage(id, parentId, folderId);
    expand(parentId || folderId || ROOT);
  }
  function more(id: string, kind: Menu['kind'], title: string) {
    return <button type="button" className="filetree-more" aria-label={'Actions for ' + title} aria-haspopup="menu"
      aria-expanded={menu?.id === id} onClick={e => openMenu(e, id, kind)}><Icon name="more" size={16}/></button>;
  }
  function pinButton(id: string, title: string, selected: boolean, planner?: { kind: PlannerKind; workspaceId: string; folderId?: string }) {
    const label = (selected ? 'Unpin ' : 'Pin ') + title;
    return <button type="button" className={'page-pin-button' + (selected ? ' is-pinned' : '')}
      aria-label={label} aria-pressed={selected} title={label} onClick={() => onTogglePin(id, planner)}>
      <Icon name="pin" size={14}/>
    </button>;
  }
  function breadcrumb(doc: FlowDocument): string {
    const parts: string[] = [];
    const seen = new Set([doc.id]);
    let current = doc;
    while (current.parentId && !seen.has(current.parentId)) {
      const parent = allById.get(current.parentId);
      if (!parent) break;
      seen.add(parent.id);
      parts.unshift(parent.title);
      current = parent;
    }
    parts.unshift((current.folderId && folderNames.get(current.folderId)) || 'workspace');
    return parts.join(' / ');
  }
  function row(doc: FlowDocument, depth = 0): React.ReactNode {
    const children = tree.children.get(doc.id) || [];
    const expanded = !closed.has(doc.id);
    return <div className="private-page-group" key={doc.id} role="treeitem" aria-selected={doc.id === activeId} aria-level={depth + 1}
      aria-expanded={children.length ? expanded : undefined}>
      <DropRow id={doc.id} destination={{ parentId: doc.id }} disabled={!!doc.asset || invalidTargets.has(doc.id)}
        className={'filetree-row private-page-row' + (doc.id === activeId ? ' is-active' : '')}
        style={{ paddingInlineStart: 5 + Math.min(depth, 12) * 14 }}>
        <button type="button" className={'private-page-icon' + (children.length && expanded ? ' is-open' : '')}
          aria-label={children.length ? (expanded ? 'Collapse ' : 'Expand ') + doc.title : 'Open ' + doc.title}
          onClick={() => children.length ? toggle(doc.id) : onOpen(doc.id)}>
          <span className="private-file-icon"><FileGlyph doc={doc}/></span>
          {children.length > 0 && <span className="private-chevron"><Icon name="chevron" size={13}/></span>}
        </button>
        {editing === doc.id ? <Rename title={doc.title} onSave={value => { onRenameDocument(doc.id, value); setEditing(null); }}
          onCancel={() => setEditing(null)}/> : <DragLabel doc={doc} onOpen={onOpen}/>}
        {!doc.asset && <button type="button" className="private-add-child" aria-label={'Add subpage to ' + doc.title}
          onClick={() => { expand(doc.id); onNewDocument(doc.workspaceId, doc.folderId, doc.id); }}><Icon name="plus" size={14}/></button>}
        {pinButton(doc.id, doc.title, !!doc.pinnedAt)}
        {more(doc.id, 'page', doc.title)}
      </DropRow>
      {expanded && children.length > 0 && <div role="group">{children.map(child => row(child, depth + 1))}</div>}
    </div>;
  }
  return <>
    <div className="private-tree-heading">
      <span>{searching ? 'Search results' : 'Private'}</span>
      {!searching && <div><button type="button" title="New folder" aria-label="New folder" disabled={!defaultWorkspace}
        onClick={() => onNewFolder(defaultWorkspace)}><TreeGlyph kind="folder"/></button>
        <button type="button" title="New page" aria-label="New page" disabled={!defaultWorkspace}
          onClick={onNewPageInSelection}><Icon name="plus" size={16}/></button></div>}
    </div>
    <DndContext sensors={sensors} collisionDetection={collision} onDragStart={e => setMoving(String(e.active.data.current?.docId || ''))}
      onDragOver={dragOver} onDragEnd={dropped} onDragCancel={() => { setMoving(null); setHoverTarget(null); }}>
    <div className="filetree-scroll private-tree" role="tree" aria-label={searching ? 'Search results' : 'Private pages'}>
      {searching ? <>
        {documents.map(doc => <div key={doc.id} role="treeitem" aria-selected={doc.id === activeId} className={'filetree-result' + (doc.id === activeId ? ' is-active' : '')}>
          <button type="button" className="filetree-result-open" onClick={() => onOpen(doc.id)}><FileGlyph doc={doc}/>
            <span className="filetree-result-copy"><span className="filetree-result-title">{doc.title}</span>
              <span className="filetree-result-path" title={breadcrumb(doc)}>{breadcrumb(doc)}</span>
              <span className="filetree-result-snippet">{hitsById.get(doc.id)?.snippet}</span></span>
          </button>{pinButton(doc.id, doc.title, !!doc.pinnedAt)}</div>)}
        {!documents.length && <div className="filetree-empty">{searchPending ? 'Searching…' : 'No matching pages'}</div>}
      </> : <>
        {pinned.length > 0 && <div className="pinned-pages" role="group" aria-label="Pinned pages">
          <div className="pinned-pages-heading" aria-hidden="true">Pinned</div>
          {pinned.map(doc => <div key={doc.id} role="treeitem" aria-level={1} aria-selected={doc.id === activeId}
            className={'filetree-row pinned-page-row' + (doc.id === activeId ? ' is-active' : '')}>
            <DragLabel doc={doc} onOpen={onOpen} pinned active={doc.id === activeId}/>
            {pinButton(doc.id, doc.title, true)}
          </div>)}
        </div>}
        {tree.topLevelFolders.map(folder => {
          const open = !closed.has(folder.id);
          return <div key={folder.id} className="workspace-sibling-folder" role="treeitem" aria-level={1} aria-expanded={open} aria-selected={selectedFolderId === folder.id}>
            <DropRow id={folder.id} destination={{ folderId: folder.id }}
              className={'filetree-row private-page-row private-folder-row' + (selectedFolderId === folder.id ? ' is-selected-folder' : '')}
              style={{ paddingInlineStart: 2 }}>
              <button type="button" className="workspace-folder-toggle" onClick={() => { onSelectFolder(folder.id); toggle(folder.id); }}
                aria-label={(open ? 'Collapse ' : 'Expand ') + folder.name}>
                <span className={'workspace-root-chevron' + (open ? ' is-open' : '')}><Icon name="chevron" size={12}/></span>
                <TreeGlyph kind="folder" open={open}/>
              </button>
              {editing === folder.id ? <Rename title={folder.name} onSave={value => { onRenameFolder(folder.id, value); setEditing(null); }} onCancel={() => setEditing(null)}/>
                : <button type="button" className="filetree-label" onClick={() => { onSelectFolder(folder.id); expand(folder.id); }}>{folder.name}</button>}
              <button type="button" className="private-add-child" aria-label={'Add page to ' + folder.name} onClick={() => { expand(folder.id); onNewDocument(folder.workspaceId, folder.id); }}><Icon name="plus" size={14}/></button>
              {more(folder.id, 'folder', folder.name)}
            </DropRow>
            {open && <div role="group">{(tree.children.get('folder:' + folder.id) || []).map(doc => row(doc, 1))}</div>}
          </div>;
        })}
        <div className="workspace-root" role="treeitem" aria-level={1} aria-expanded={!closed.has(ROOT)} aria-selected={selectedFolderId === null}>
          <DropRow id={ROOT} destination={{}} className={'filetree-row workspace-root-row' + (selectedFolderId === null ? ' is-selected-folder' : '')}>
            <button type="button" className="workspace-root-toggle" onClick={() => { onSelectFolder(null); toggle(ROOT); }}
              aria-label={(closed.has(ROOT) ? 'Expand ' : 'Collapse ') + 'workspace'}>
              <span className={'workspace-root-chevron' + (!closed.has(ROOT) ? ' is-open' : '')}><Icon name="chevron" size={12}/></span>
              <TreeGlyph kind="folder" open={!closed.has(ROOT)}/>
              <span>workspace</span>
            </button>
            <button type="button" className="private-add-child" aria-label="Add page to workspace" disabled={!defaultWorkspace}
              onClick={() => { expand(ROOT); onNewDocument(defaultWorkspace); }}><Icon name="plus" size={14}/></button>
          </DropRow>
          {!closed.has(ROOT) && <div className="workspace-root-children" role="group">
        {tree.roots.map(doc => row(doc, 1))}
        <DropRow id="root" destination={{}} className="private-root-drop">
          <button type="button" disabled={!defaultWorkspace} onClick={() => onNewDocument(defaultWorkspace)}><Icon name="plus" size={15}/> Add new</button>
        </DropRow>
          </div>}
        </div>
      </>}
    </div>
    {createPortal(<DragOverlay dropAnimation={null}>{moving && <div className="flow-drag-overlay">{allById.get(moving) && <FileGlyph doc={allById.get(moving)!}/>}<span>{allById.get(moving)?.title || 'Untitled'}</span></div>}</DragOverlay>, document.body)}
    </DndContext>
    {menu && createPortal(<div role="menu" className="filetree-menu private-page-menu" style={{ left: menu.x, top: menu.y }}>
      <div className="private-menu-label"><SuppliedIcon kind="lock" size={13}/><span>Private pages</span></div>
      {menu.kind === 'page' && <button type="button" role="menuitem" onClick={() => {
        const page = byId.get(menu.id); if (page && !page.asset) { expand(page.id); onNewDocument(page.workspaceId, page.folderId, page.id); } setMenu(null);
      }}><Icon name="plus" size={15}/> Add subpage</button>}
      {menu.kind === 'page' && <button type="button" role="menuitem" className="page-pin-menu" onClick={() => { onTogglePin(menu.id); setMenu(null); }}>
        <Icon name="pin" size={15}/> {allById.get(menu.id)?.pinnedAt ? 'Unpin page' : 'Pin page'}
      </button>}
      <button type="button" role="menuitem" onClick={() => { setEditing(menu.id); setMenu(null); }}><Icon name="edit" size={15}/> Rename</button>
      {menu.kind === 'page' && !byId.get(menu.id)?.asset && <button type="button" role="menuitem" onClick={() => { onDuplicateDocument(menu.id); setMenu(null); }}><Icon name="copy" size={15}/> Duplicate</button>}
      {menu.kind === 'page' && <button type="button" role="menuitem" onClick={() => { onMovePage(menu.id); setMenu(null); }}><TreeGlyph kind="folder"/> Move to root</button>}
      <button type="button" role="menuitem" className="filetree-delete" onClick={() => { if (menu.kind === 'page') onDeleteDocument(menu.id); else onDeleteFolder(menu.id); setMenu(null); }}><Icon name="trash" size={15}/> Delete</button>
    </div>, document.body)}
  </>;
}
export default memo(WorkspaceTree);
