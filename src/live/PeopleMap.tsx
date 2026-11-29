/**
 * People › Map, on a real workspace: the people the person works with, the companies they are at, the projects Timmy
 * found and the person kept, the files and meetings that belong to them, and the promises still open, as a network.
 * Connected things are drawn near each other; bigger means more going on. Click anything to see what it is and what
 * it connects to; focus on it to see only that; filter by kind; search by name.
 * The data is what Timmy already keeps (server/src/ontology/map.ts); nothing new is read or stored.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ArrowRight, Building2, CalendarDays, FileText, FolderKanban, Handshake, Mail, Search, Users, X } from 'lucide-react';
import type { Thread } from '../data/types';
import { forceLayout } from '../lib/forceLayout';
import { byNewest, useStore } from '../state/store';
import { api, type MapNode, type MapNodeType, type WorkspaceMap } from './api';
import { FileViewer } from './FileViewer';

const KINDS: { type: MapNodeType; label: string; icon: typeof Users }[] = [
  { type: 'person', label: 'People', icon: Users },
  { type: 'company', label: 'Companies', icon: Building2 },
  { type: 'project', label: 'Projects', icon: FolderKanban },
  { type: 'file', label: 'Files', icon: FileText },
  { type: 'meeting', label: 'Meetings', icon: CalendarDays },
  { type: 'promise', label: 'Promises', icon: Handshake },
];
const GROUP: Record<MapNodeType, number> = { project: 0, company: 1, person: 2, file: 3, meeting: 4, promise: 5 };

/** A dot sized by how much is going on, its name under it; lines meet at its middle. */
function Dot({ data }: NodeProps) {
  const d = data as { label: string; kind: MapNodeType };
  const Icon = KINDS.find((k) => k.type === d.kind)!.icon;
  return (
    <div className="pm-dot-wrap">
      <Handle type="target" position={Position.Top} className="pm-handle" isConnectable={false} />
      <span className="pm-dot">
        <Icon size={13} aria-hidden />
      </span>
      <span className="pm-label">{d.label}</span>
      <Handle type="source" position={Position.Bottom} className="pm-handle" isConnectable={false} />
    </div>
  );
}
const NODE_TYPES = { dot: Dot };

export default function PeopleMap() {
  const [map, setMap] = useState<WorkspaceMap | null>(null);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    let gone = false;
    api
      .peopleMap()
      .then((m) => !gone && setMap(m))
      .catch((e: Error) => !gone && setError(e.message));
    return () => {
      gone = true;
    };
  }, [round]);
  if (error)
    return (
      <p className="live-error" role="alert">
        {error}
      </p>
    );
  if (!map)
    return (
      <p className="pm-note" role="status">
        Drawing your map…
      </p>
    );
  if (!map.nodes.length)
    return (
      <div className="card empty">
        <span className="empty-icon">
          <Users size={20} />
        </span>
        <strong>Nothing to map yet</strong>
        <span>Connect your mail and Timmy maps the people you work with, their companies and your projects as mail comes in.</span>
      </div>
    );
  return (
    <ReactFlowProvider>
      <MapView map={map} onChanged={() => setRound((n) => n + 1)} />
    </ReactFlowProvider>
  );
}

function MapView({ map, onChanged }: { map: WorkspaceMap; onChanged: () => void }) {
  const { state, dispatch } = useStore();
  const flow = useReactFlow();
  const [shown, setShown] = useState<Set<MapNodeType>>(() => new Set(KINDS.map((k) => k.type)));
  const [focus, setFocus] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [viewing, setViewing] = useState<{ id: string; name: string } | null>(null);

  const byId = useMemo(() => new Map(map.nodes.map((n) => [n.id, n])), [map]);
  const neighbours = useMemo(() => {
    const out = new Map<string, Set<string>>();
    for (const e of map.edges) {
      (out.get(e.source) ?? out.set(e.source, new Set()).get(e.source)!).add(e.target);
      (out.get(e.target) ?? out.set(e.target, new Set()).get(e.target)!).add(e.source);
    }
    return out;
  }, [map]);

  // What is drawn: the kinds switched on, and with a focus only what is within two steps of it.
  const visible = useMemo(() => {
    let ids = new Set(map.nodes.filter((n) => shown.has(n.type)).map((n) => n.id));
    if (focus && byId.has(focus)) {
      const near = new Set([focus]);
      for (const a of neighbours.get(focus) ?? []) {
        near.add(a);
        if (byId.get(a)?.type !== 'person' || byId.get(focus)?.type !== 'person') for (const b of neighbours.get(a) ?? []) near.add(b);
      }
      ids = new Set([...ids].filter((id) => near.has(id)));
      ids.add(focus);
    }
    return ids;
  }, [map, shown, focus, byId, neighbours]);

  const positions = useMemo(() => {
    const nodes = map.nodes.filter((n) => visible.has(n.id)).map((n) => ({ id: n.id, size: size(n), group: GROUP[n.type] }));
    const edges = map.edges.filter((e) => visible.has(e.source) && visible.has(e.target));
    return forceLayout(nodes, edges);
  }, [map, visible]);

  const lit = useMemo(() => (selected ? new Set([selected, ...(neighbours.get(selected) ?? [])]) : null), [selected, neighbours]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? map.nodes.filter((n) => visible.has(n.id) && (n.label.toLowerCase().includes(q) || (n.sub ?? '').toLowerCase().includes(q))) : [];
  }, [query, map, visible]);

  const nodes: Node[] = useMemo(
    () =>
      map.nodes
        .filter((n) => visible.has(n.id))
        .map((n) => {
          const p = positions.get(n.id) ?? { x: 0, y: 0 };
          const s = size(n);
          const dim = lit ? !lit.has(n.id) : false;
          return {
            id: n.id,
            position: { x: p.x - s / 2, y: p.y - s / 2 },
            type: 'dot',
            data: { label: n.label, kind: n.type },
            className: `pm-node pm-${n.type}${selected === n.id ? ' pm-selected' : ''}${dim ? ' pm-dim' : ''}${matches.some((m) => m.id === n.id) ? ' pm-match' : ''}`,
            style: { width: s, height: s, ['--pm-size' as string]: `${s}px` },
            draggable: true,
          };
        }),
    [map, visible, positions, lit, selected, matches],
  );
  const edges: Edge[] = useMemo(
    () =>
      map.edges
        .filter((e) => visible.has(e.source) && visible.has(e.target))
        .map((e) => ({ id: `${e.source}~${e.target}~${e.kind}`, source: e.source, target: e.target, type: 'straight', className: `pm-edge pm-edge-${e.kind}${lit && !(lit.has(e.source) && lit.has(e.target) && (e.source === selected || e.target === selected)) ? ' pm-dim' : ''}` })),
    [map, visible, lit, selected],
  );

  const goTo = (id: string) => {
    setSelected(id);
    const p = positions.get(id);
    if (p) void flow.setCenter(p.x, p.y, { zoom: 1.1, duration: 400 });
  };

  const counts = KINDS.map((k) => ({ ...k, on: map.nodes.filter((n) => n.type === k.type).length }));
  const total = (t: MapNodeType) => ({ person: map.totals.people, company: map.totals.companies, project: map.totals.projects, file: map.totals.files, meeting: map.totals.meetings, promise: map.totals.promises })[t];
  const sel = selected ? byId.get(selected) : undefined;

  return (
    <div className="pm">
      <div className="pm-bar">
        <label className="pm-search">
          <Search size={14} aria-hidden />
          <input
            className="input"
            type="search"
            placeholder="Find a person, company or project"
            aria-label="Find on the map"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches[0]) goTo(matches[0].id);
            }}
          />
        </label>
        <div className="pm-kinds" role="group" aria-label="Show on the map">
          {counts
            .filter((k) => k.on > 0)
            .map((k) => (
              <button
                key={k.type}
                type="button"
                className={`pm-kind pm-kind-${k.type}`}
                aria-pressed={shown.has(k.type)}
                title={total(k.type) > k.on ? `${k.on} of ${total(k.type)} shown: the most active` : undefined}
                onClick={() => setShown((s) => (s.has(k.type) ? new Set([...s].filter((x) => x !== k.type)) : new Set([...s, k.type])))}
              >
                <k.icon size={13} aria-hidden />
                {k.label} <span className="pm-kind-count">{k.on}</span>
              </button>
            ))}
        </div>
        {focus && (
          <button type="button" className="btn btn-sm" onClick={() => setFocus(null)}>
            <X size={13} />
            Show everything
          </button>
        )}
      </div>
      <div className="pm-body">
        <div className="pm-canvas" aria-label="Map of the people, companies and projects you work with">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            fitView
            fitViewOptions={{ padding: 0.12 }}
            minZoom={0.1}
            maxZoom={2}
            nodesConnectable={false}
            elementsSelectable={false}
            proOptions={{ hideAttribution: true }}
            onNodeClick={(_e, n) => setSelected(n.id)}
            onPaneClick={() => setSelected(null)}
          >
            <Background gap={28} size={1} />
            <Controls showInteractive={false} position="top-right" />
          </ReactFlow>
        </div>
        {sel && (
          <Details
            node={sel}
            near={[...(neighbours.get(sel.id) ?? [])].map((id) => byId.get(id)!).filter(Boolean)}
            threads={threadsOf(sel, state.threads)}
            onPick={goTo}
            onFocus={() => {
              setFocus(sel.id);
              void setTimeout(() => flow.fitView({ padding: 0.15, duration: 400 }), 30);
            }}
            focused={focus === sel.id}
            onClose={() => setSelected(null)}
            onOpenThread={(id) => dispatch({ type: 'openThread', id })}
            onOpenProject={(id) => dispatch({ type: 'navigate', route: { view: 'project', id, tab: 'overview' } })}
            onOpenFile={(id, name) => setViewing({ id, name })}
            belongs={
              <Belongs
                key={sel.id}
                node={sel}
                near={[...(neighbours.get(sel.id) ?? [])].map((id) => byId.get(id)!).filter(Boolean)}
                companies={map.nodes.filter((n) => n.type === 'company')}
                onChanged={onChanged}
              />
            }
          />
        )}
      </div>
      {viewing && <FileViewer itemId={viewing.id} name={viewing.name} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** Size on the map, from how much is going on. */
function size(n: MapNode): number {
  const base = n.type === 'project' ? 54 : n.type === 'company' ? 40 : n.type === 'person' ? 26 : 18;
  return Math.round(base + Math.min(40, Math.sqrt(Math.max(0, n.weight)) * (n.type === 'project' ? 5 : 3)));
}

/** The threads behind a node, newest first: a person's, a company's people's, a project's. */
function threadsOf(n: MapNode, threads: Thread[]): Thread[] {
  let picked: Thread[] = [];
  if (n.type === 'person' && n.ref) picked = threads.filter((t) => t.participants.includes(`mail:${n.ref}`));
  else if (n.type === 'company' && n.ref) picked = threads.filter((t) => t.participants.some((p) => p.startsWith('mail:') && p.toLowerCase().endsWith(`@${n.ref}`)));
  else if (n.type === 'project' && n.ref) picked = threads.filter((t) => t.project === n.ref);
  else if (n.type === 'promise' && n.ref) picked = threads.filter((t) => t.id === n.ref);
  return [...picked].sort(byNewest).slice(0, 8);
}

function Details({
  node,
  near,
  threads,
  focused,
  onPick,
  onFocus,
  onClose,
  onOpenThread,
  onOpenProject,
  onOpenFile,
  belongs,
}: {
  node: MapNode;
  near: MapNode[];
  threads: Thread[];
  focused: boolean;
  onPick: (id: string) => void;
  onFocus: () => void;
  onClose: () => void;
  onOpenThread: (id: string) => void;
  onOpenProject: (id: string) => void;
  onOpenFile: (id: string, name: string) => void;
  belongs?: ReactNode;
}) {
  const kind = KINDS.find((k) => k.type === node.type)!;
  const groups = KINDS.map((k) => ({ ...k, items: near.filter((n) => n.type === k.type) })).filter((g) => g.items.length);
  return (
    <aside className="pm-details" aria-label={`About ${node.label}`}>
      <header className="pm-details-head">
        <span className={`pm-details-icon pm-${node.type}`} aria-hidden>
          <kind.icon size={16} />
        </span>
        <div>
          <h2>{node.label}</h2>
          {node.sub && <p>{node.type === 'promise' ? undefined : node.sub}</p>}
          {node.type === 'promise' && (
            <p>
              {node.who === 'me' ? 'You promised this' : 'Promised to you'}
              {node.due ? `, due ${new Date(`${node.due}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}
            </p>
          )}
        </div>
        <button type="button" className="icon-btn sm" aria-label="Close" onClick={onClose}>
          <X size={15} />
        </button>
      </header>
      <div className="pm-details-actions">
        {!focused && (
          <button type="button" className="btn btn-sm" onClick={onFocus}>
            Show only what connects
          </button>
        )}
        {node.type === 'project' && node.ref && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenProject(node.ref!)}>
            Open project
            <ArrowRight size={13} />
          </button>
        )}
        {node.type === 'file' && node.ref && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenFile(node.ref!, node.label)}>
            Open file
          </button>
        )}
      </div>
      {belongs}
      {threads.length > 0 && (
        <section>
          <h3>
            <Mail size={13} aria-hidden /> Latest threads
          </h3>
          <ul className="pm-list">
            {threads.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => onOpenThread(t.id)}>
                  {t.subject}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {groups.map((g) => (
        <section key={g.type}>
          <h3>
            <g.icon size={13} aria-hidden /> {g.label}
          </h3>
          <ul className="pm-list">
            {g.items.slice(0, 12).map((n) => (
              <li key={n.id}>
                <button type="button" onClick={() => onPick(n.id)}>
                  {n.label}
                  {n.type === 'person' && n.sub ? <span>{n.sub}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </aside>
  );
}

/**
 * What the selected thing belongs to, and the controls to change it. What the person says here wins over what Timmy
 * works out, from then on (server/src/projects/belong.ts):
 *   - a file or a meeting: its project, or none;
 *   - a person: the company they are at, or none;
 *   - a person or a company: the projects their new mail is filed into (adding one files their mail that is in no
 *     project yet);
 *   - a project: merged into another.
 */
function Belongs({ node, near, companies, onChanged }: { node: MapNode; near: MapNode[]; companies: MapNode[]; onChanged: () => void }) {
  const { state, dispatch } = useStore();
  const [busy, setBusy] = useState(false);
  const [other, setOther] = useState('');
  const [askOther, setAskOther] = useState(false);
  const [mergeInto, setMergeInto] = useState('');
  const [confirming, setConfirming] = useState(false);
  const projects = Object.values(state.ws.projects)
    .filter((p) => p.status === 'active')
    .sort((a, b) => a.num.localeCompare(b.num));
  const nameOf = (id: string) => state.ws.projects[id]?.name ?? id;
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      const said = await work();
      dispatch({ type: 'toast', text: said });
      onChanged();
    } catch (e) {
      dispatch({ type: 'toast', text: (e as Error).message, tone: 'warn' });
    } finally {
      setBusy(false);
    }
  };

  if ((node.type === 'file' || node.type === 'meeting') && node.ref) {
    const current = near.find((n) => n.type === 'project')?.ref ?? '';
    return (
      <section className="pm-belongs" aria-label="What it belongs to">
        <h3>
          <FolderKanban size={13} aria-hidden /> Project
        </h3>
        <select
          className="input"
          aria-label={`Project for ${node.label}`}
          value={current}
          disabled={busy}
          onChange={(e) => {
            const to = e.target.value || null;
            void run(async () => {
              await api.mapPlaceItem(node.ref!, to);
              return to ? `${node.label} is in ${nameOf(to)} now. Timmy leaves it there.` : `${node.label} is in no project now. Timmy won’t put it back.`;
            });
          }}
        >
          <option value="">No project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </section>
    );
  }

  if (node.type === 'person' || node.type === 'company') {
    const subject = node.type === 'person' ? `person:${node.ref}` : `org:${node.ref}`;
    const claims = node.claims ?? [];
    const currentCompany = node.company ? node.company.slice(8) : '';
    return (
      <section className="pm-belongs" aria-label="What it belongs to">
        {node.type === 'person' && node.ref && (
          <>
            <h3>
              <Building2 size={13} aria-hidden /> Company
            </h3>
            <select
              className="input"
              aria-label={`Company for ${node.label}`}
              value={askOther ? '__other' : currentCompany}
              disabled={busy}
              onChange={(e) => {
                if (e.target.value === '__other') return setAskOther(true);
                setAskOther(false);
                const to = e.target.value || null;
                void run(async () => {
                  await api.mapPlacePerson(node.ref!, to);
                  return to
                    ? `${node.label} is at ${companies.find((c) => c.ref === to)?.label ?? to} now. Their mail counts as that company’s.`
                    : `${node.label} is at no company now. Their mail counts as theirs alone.`;
                });
              }}
            >
              <option value="">No company</option>
              {companies.map((c) => (
                <option key={c.id} value={c.ref}>
                  {c.label} ({c.ref})
                </option>
              ))}
              {currentCompany && !companies.some((c) => c.ref === currentCompany) && <option value={currentCompany}>{currentCompany}</option>}
              <option value="__other">Another company…</option>
            </select>
            {askOther && (
              <form
                className="pm-other"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    const r = await api.mapPlacePerson(node.ref!, other);
                    setAskOther(false);
                    return `${node.label} is at ${r.company?.slice(4) ?? other} now.`;
                  });
                }}
              >
                <input className="input" aria-label="Company web address" placeholder="acme.com" value={other} onChange={(e) => setOther(e.target.value)} />
                <button className="btn btn-sm" disabled={busy || !other.trim()}>
                  Save
                </button>
              </form>
            )}
            <p className="pm-hint">{node.placed ? 'You set this.' : 'From their email address.'}</p>
          </>
        )}
        <h3>
          <FolderKanban size={13} aria-hidden /> New mail goes to
        </h3>
        {claims.length ? (
          <ul className="pm-chips">
            {claims.map((pid) => (
              <li key={pid} className="pm-chip">
                {nameOf(pid)}
                <button
                  type="button"
                  aria-label={`Take ${node.label} out of ${nameOf(pid)}`}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api.mapBelongs(subject, pid, false);
                      return `${node.label}’s new mail won’t go to ${nameOf(pid)} any more. What is already there stays.`;
                    })
                  }
                >
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pm-hint">No project yet.</p>
        )}
        <select
          className="input"
          aria-label={`Add ${node.label} to a project`}
          value=""
          disabled={busy}
          onChange={(e) => {
            const to = e.target.value;
            if (!to) return;
            void run(async () => {
              const r = await api.mapBelongs(subject, to, true);
              return `${node.label}’s new mail goes to ${nameOf(to)}${r.filed ? `, and ${r.filed} of their thread${r.filed === 1 ? '' : 's'} went there now` : ''}.`;
            });
          }}
        >
          <option value="">Add to a project…</option>
          {projects
            .filter((p) => !claims.includes(p.id))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </section>
    );
  }

  if (node.type === 'project' && node.ref) {
    const others = projects.filter((p) => p.id !== node.ref);
    if (!others.length) return null;
    return (
      <section className="pm-belongs" aria-label="Merge">
        <h3>
          <FolderKanban size={13} aria-hidden /> Merge into another project
        </h3>
        <select className="input" aria-label={`Merge ${node.label} into`} value={mergeInto} disabled={busy} onChange={(e) => (setMergeInto(e.target.value), setConfirming(false))}>
          <option value="">Choose a project…</option>
          {others.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {mergeInto && (
          <div className="pm-merge">
            <p className="pm-hint">
              Everything in {node.label} moves to {nameOf(mergeInto)}: its mail, to-dos, pages, files, meetings and invoices, and whose mail goes there. {node.label} is archived.
            </p>
            {confirming ? (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await api.mergeProject(node.ref!, mergeInto);
                    return `Merged ${node.label} into ${nameOf(mergeInto)}: ${r.moved} moved.`;
                  })
                }
              >
                Merge {node.label} into {nameOf(mergeInto)}
              </button>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => setConfirming(true)}>
                Merge…
              </button>
            )}
          </div>
        )}
      </section>
    );
  }
  return null;
}
