/**
 * Projects › Detect projects, on a real workspace. Timmy scans the last 90 days of mail, meetings and Drive files,
 * groups them into the projects they seem to be about (server/src/projects/detect.ts) and shows them as a list and as a
 * map of who and what belongs together. The person keeps, renames, merges or drops each; what is kept becomes projects,
 * their threads go in them, and new mail from the same people follows. Nothing changes in the mailbox or in Drive.
 */
import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, ReactFlow, ReactFlowProvider, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Building2, FileText, FolderKanban, Mail, Radar, Users } from 'lucide-react';
import { Modal } from '../components/kit';
import { useStore } from '../state/store';
import { api, type DetectedProject, type ProjectScan } from './api';

const KIND_LABEL: Record<DetectedProject['kind'], string> = { client: 'Client work', deal: 'Deal', hiring: 'Hiring', vendor: 'Supplier', internal: 'Internal', personal: 'Personal', other: 'Project' };

interface Choice {
  keep: boolean;
  name: string;
  into: string;
}

export default function DetectProjects({ onClose }: { onClose: () => void }) {
  const { dispatch } = useStore();
  const [scan, setScan] = useState<ProjectScan | null | undefined>(undefined);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [focus, setFocus] = useState<string | null>(null);
  /** Files and meetings moved before keeping: item → another group, a project ('project:<id>'), or out of all (null). */
  const [moves, setMoves] = useState<Record<string, string | null>>({});
  const { state } = useStore();
  const projects = Object.values(state.ws.projects)
    .filter((p) => p.status === 'active')
    .sort((a, b) => a.num.localeCompare(b.num));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // The latest scan, and while one runs, its state every two seconds.
  useEffect(() => {
    let gone = false;
    let timer = 0;
    const look = () =>
      api
        .projectScan()
        .then((r) => {
          if (gone) return;
          setScan(r.scan);
          if (r.scan?.status === 'running') timer = window.setTimeout(look, 2000);
        })
        .catch((e: Error) => !gone && setError(e.message));
    void look();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [scan?.id, scan?.status === 'running']);

  // Everything found starts out kept, under the name Timmy gave it; what is the same work as a project the workspace
  // has starts out added to that project.
  useEffect(() => {
    if (scan?.status !== 'ready') return;
    setChoices(Object.fromEntries(scan.proposals.map((p) => [p.id, { keep: true, name: p.existing?.name ?? p.name, into: p.existing ? `project:${p.existing.id}` : '' }])));
    setMoves({});
  }, [scan?.id, scan?.status]);

  const start = async () => {
    setError('');
    setBusy(true);
    try {
      setScan(await api.detectProjects());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const keep = async () => {
    if (!scan) return;
    setBusy(true);
    setError('');
    try {
      const sent = scan.proposals.map((p) => {
        const c = choices[p.id]!;
        return { id: p.id, keep: c.keep || !!c.into, ...(c.name.trim() && c.name.trim() !== p.name ? { name: c.name.trim() } : {}), ...(c.into ? { into: c.into } : {}) };
      });
      const r = await api.keepProjects(
        scan.id,
        sent,
        Object.entries(moves).map(([item, to]) => ({ item, to })),
      );
      const threads = [...r.created, ...r.added].reduce((n, c) => n + c.threads, 0);
      const what = [
        r.created.length ? `Created ${r.created.length === 1 ? r.created[0]!.name : `${r.created.length} projects`}` : '',
        r.added.length ? `added to ${r.added.length === 1 ? r.added[0]!.name : `${r.added.length} of your projects`}` : '',
      ]
        .filter(Boolean)
        .join(' and ');
      dispatch({
        type: 'toast',
        text: what ? `${what[0]!.toUpperCase()}${what.slice(1)} and put ${threads} thread${threads === 1 ? '' : 's'} in ${r.created.length + r.added.length === 1 ? 'it' : 'them'}. New mail from the same people goes there too.` : 'Nothing was kept.',
      });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const kept = scan?.status === 'ready' ? scan.proposals.filter((p) => choices[p.id]?.keep && !choices[p.id]?.into) : [];
  const adding = scan?.status === 'ready' ? new Set(scan.proposals.map((p) => choices[p.id]?.into).filter((x): x is string => !!x?.startsWith('project:'))).size : 0;
  const ready = scan?.status === 'ready';
  /** Every file and meeting the scan found, with the group it was found in. */
  const items = ready
    ? scan.proposals.flatMap((p) => [
        ...p.files.map((f) => ({ id: f.itemId, name: f.name, kind: 'file' as const, owner: p.id })),
        ...p.meetings.map((m) => ({ id: m.itemId, name: m.title, kind: 'meeting' as const, owner: p.id })),
      ])
    : [];
  // The map draws each group with the files and meetings it has after the person's moves.
  const shown = ready
    ? scan.proposals.map((p) => {
        const here = items.filter((i) => (i.id in moves ? moves[i.id] === p.id : i.owner === p.id));
        const all = [...scan.proposals.flatMap((x) => x.files)];
        const meets = [...scan.proposals.flatMap((x) => x.meetings)];
        return { ...p, files: here.filter((i) => i.kind === 'file').map((i) => all.find((f) => f.itemId === i.id)!), meetings: here.filter((i) => i.kind === 'meeting').map((i) => meets.find((m) => m.itemId === i.id)!) };
      })
    : [];
  const keepLabel =
    [
      kept.length ? `Create ${kept.length === 1 ? '1 project' : `${kept.length} projects`}` : '',
      adding ? `${kept.length ? 'add to' : 'Add to'} ${adding === 1 ? '1 of yours' : `${adding} of yours`}` : '',
    ]
      .filter(Boolean)
      .join(' and ') || 'Keep none';

  return (
    <Modal
      open
      onClose={onClose}
      width={ready ? 1180 : 560}
      title={ready ? `Timmy found ${scan.proposals.length === 1 ? '1 project' : `${scan.proposals.length} projects`}` : 'Detect projects'}
      description={
        ready
          ? `Keep, rename or merge what fits, and drop the rest. What is the same work as one of your projects is added to it.${scan.looked.known ? ` ${scan.looked.known === 1 ? '1 group is' : `${scan.looked.known} groups are`} already all in your projects, so not shown.` : ''} Nothing changes in your mailbox or Drive.`
          : undefined
      }
      footer={
        ready ? (
          <>
            <button className="btn btn-sm btn-ghost dp-again" disabled={busy} onClick={() => void start()}>
              Scan again
            </button>
            <button className="btn btn-sm btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-sm btn-primary" disabled={busy || !scan.proposals.length} onClick={() => void keep()}>
              <FolderKanban size={14} />
              {keepLabel}
            </button>
          </>
        ) : undefined
      }
    >
      {error && (
        <p className="live-error" role="alert">
          {error}
        </p>
      )}
      {scan === undefined ? (
        <p className="dp-note" role="status">
          One moment…
        </p>
      ) : scan?.status === 'running' ? (
        <div className="dp-running" role="status">
          <Radar size={22} className="dp-spin" aria-hidden />
          <div>
            <strong>Reading your mail, meetings and files…</strong>
            <span>Timmy groups them by who you work with and what about, then names each group. This takes about a minute.</span>
          </div>
        </div>
      ) : ready ? (
        scan.proposals.length ? (
          <div className="dp-review">
            <div className="dp-col">
              <ul className="dp-list" aria-label="Projects found">
                {scan.proposals.map((p) => (
                  <Found
                    key={p.id}
                    p={p}
                    all={scan.proposals}
                    projects={projects}
                    choices={choices}
                    choice={choices[p.id]}
                    focused={focus === p.id}
                    onFocus={() => setFocus(p.id)}
                    onChange={(c) => setChoices((x) => ({ ...x, [p.id]: { ...x[p.id]!, ...c } }))}
                    here={items.filter((i) => (i.id in moves ? moves[i.id] === p.id : i.owner === p.id))}
                    onMove={(item, owner, to) =>
                      setMoves((m) => {
                        const next = { ...m };
                        if (to === owner) delete next[item];
                        else next[item] = to;
                        return next;
                      })
                    }
                  />
                ))}
              </ul>
              {Object.keys(moves).length > 0 && (
                <div className="dp-moved" aria-label="Files and meetings you moved">
                  <strong>You moved</strong>
                  <ul>
                    {Object.entries(moves).map(([item, to]) => {
                      const i = items.find((x) => x.id === item);
                      const where =
                        to === null
                          ? 'in no project'
                          : to.startsWith('project:')
                            ? projects.find((x) => `project:${x.id}` === to)?.name
                            : choices[to]?.name || scan.proposals.find((x) => x.id === to)?.name;
                      return (
                        <li key={item}>
                          {i?.name} → {where}
                          <button
                            className="link-btn"
                            onClick={() =>
                              setMoves((m) => {
                                const next = { ...m };
                                delete next[item];
                                return next;
                              })
                            }
                          >
                            Put back
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
            <div className="dp-map" aria-label="Map of who and what belongs together">
              <ReactFlowProvider>
                <ProjectMap proposals={shown} choices={choices} focus={focus} onFocus={setFocus} />
              </ReactFlowProvider>
              <MapLegend />
            </div>
          </div>
        ) : (
          <p className="dp-note">Timmy didn’t find anything that looks like a project yet: no company or person comes up in more than one thread. Try again once more mail has come in.</p>
        )
      ) : (
        <div className="dp-intro">
          <p>
            Timmy reads the last 90 days of your mail, meetings and Drive files and groups them into the projects they seem to be about: the clients, deals, hires and suppliers you work with, and what you and your colleagues are planning.
          </p>
          <ul>
            <li>You see what it found as a list and a map, and choose what to keep, rename or merge.</li>
            <li>What you keep becomes projects: their threads go in them, their files and meetings are linked, and new mail from the same people goes there too.</li>
            <li>Nothing changes in your mailbox or your Drive.</li>
          </ul>
          {scan?.status === 'failed' && <p className="live-error">{scan.error ?? 'The last scan didn’t finish.'}</p>}
          {scan?.status === 'applied' && <p className="dp-note">You last kept projects from a scan on {new Date(scan.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. A new scan finds what has come in since, and what you dropped.</p>}
          <div className="dp-intro-actions">
            <button className="btn btn-primary" disabled={busy} onClick={() => void start()}>
              <Radar size={15} />
              Scan my mail
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** One project found: keep it, rename it, merge it into another or into one of yours, or drop it; and move its files and meetings. */
function Found({
  p,
  all,
  projects,
  choices,
  choice,
  focused,
  onFocus,
  onChange,
  here,
  onMove,
}: {
  p: DetectedProject;
  all: DetectedProject[];
  projects: { id: string; name: string }[];
  choices: Record<string, Choice>;
  choice?: Choice;
  focused: boolean;
  onFocus: () => void;
  onChange: (c: Partial<Choice>) => void;
  here: { id: string; name: string; kind: 'file' | 'meeting'; owner: string }[];
  onMove: (item: string, owner: string, to: string | null) => void;
}) {
  if (!choice) return null;
  // Only into one that is kept, under the name it has now, or into one of the workspace's projects.
  const others = all.filter((o) => o.id !== p.id && choices[o.id]?.keep && !choices[o.id]?.into);
  const intoMine = choice.into.startsWith('project:') ? projects.find((x) => `project:${x.id}` === choice.into) : undefined;
  const threads = p.existing ? p.fresh : p.threads.length;
  return (
    <li className="dp-item" data-focused={focused ? 'true' : undefined} data-dropped={!choice.keep && !choice.into ? 'true' : undefined} onMouseEnter={onFocus} onFocus={onFocus}>
      <div className="dp-item-top">
        <input
          type="checkbox"
          checked={choice.keep && (!choice.into || choice.into.startsWith('project:'))}
          aria-label={`Keep ${choice.name}`}
          onChange={(e) => onChange({ keep: e.target.checked, into: e.target.checked && p.existing ? `project:${p.existing.id}` : '' })}
        />
        <input
          className="input dp-name"
          value={intoMine ? intoMine.name : choice.name}
          aria-label="Project name"
          maxLength={60}
          disabled={!choice.keep || !!choice.into}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <span className="dp-kind">{KIND_LABEL[p.kind]}</span>
      </div>
      {p.existing && <p className="dp-existing">The same work as your project {p.existing.name}: keeping it adds what is new there.</p>}
      {p.summary && <p className="dp-summary">{p.summary}</p>}
      <p className="dp-counts">
        <span>
          <Mail size={12} aria-hidden /> {threads} {p.existing ? 'new ' : ''}
          thread{threads === 1 ? '' : 's'}
        </span>
        <span>
          <Users size={12} aria-hidden />{' '}
          {p.people
            .slice(0, 3)
            .map((x) => x.name)
            .join(', ')}
          {p.people.length > 3 ? ` +${p.people.length - 3}` : ''}
        </span>
        {here.length > 0 && (
          <span>
            <FileText size={12} aria-hidden /> {here.length} file
            {here.length === 1 ? '' : 's'} and meeting
            {here.length === 1 ? '' : 's'}
          </span>
        )}
      </p>
      <p className="dp-subjects">{p.subjects.slice(0, 3).join(' · ')}</p>
      {(others.length > 0 || projects.length > 0) && (
        <label className="dp-merge">
          <span>{choice.into.startsWith('project:') ? 'Add to' : 'Merge into'}</span>
          <select className="input" aria-label={`Merge ${choice.name} into`} value={choice.into} onChange={(e) => onChange({ into: e.target.value, keep: e.target.value ? true : choice.keep })}>
            <option value="">— (a new project)</option>
            {projects.length > 0 && (
              <optgroup label="Your projects">
                {projects.map((o) => (
                  <option key={o.id} value={`project:${o.id}`}>
                    {o.name}
                  </option>
                ))}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label="Found now">
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {choices[o.id]?.name.trim() || o.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
      )}
      {here.length > 0 && (
        <details className="dp-items">
          <summary>Files and meetings ({here.length})</summary>
          <ul>
            {here.map((i) => (
              <li key={i.id}>
                {i.kind === 'file' ? <FileText size={12} aria-hidden /> : <Mail size={12} aria-hidden />}
                <span className="dp-item-name">{i.name}</span>
                <select className="input" aria-label={`Move ${i.name}`} value={p.id} onChange={(e) => onMove(i.id, i.owner, e.target.value === '__out' ? null : e.target.value)}>
                  <option value={p.id}>Here</option>
                  {all
                    .filter((o) => o.id !== p.id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {choices[o.id]?.name.trim() || o.name}
                      </option>
                    ))}
                  {projects.length > 0 && (
                    <optgroup label="Your projects">
                      {projects.map((o) => (
                        <option key={o.id} value={`project:${o.id}`}>
                          {o.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="__out">In no project</option>
                </select>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

/**
 * The map: each project in the middle of its company, its people and its files. Projects sit on a ring, and what
 * belongs to each sits around it, so groups that share people are easy to tell apart.
 */
function ProjectMap({ proposals, choices, focus, onFocus }: { proposals: DetectedProject[]; choices: Record<string, Choice>; focus: string | null; onFocus: (id: string) => void }) {
  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const ring = Math.max(260, proposals.length * 70);
    const people = new Map<string, string>();
    proposals.forEach((p, i) => {
      const angle = (2 * Math.PI * i) / Math.max(proposals.length, 1) - Math.PI / 2;
      const cx = Math.cos(angle) * ring;
      const cy = Math.sin(angle) * ring;
      const c = choices[p.id];
      const dropped = c && !c.keep && !c.into;
      const label = c?.into ? `${c.name} → ${choices[c.into]?.name ?? ''}` : c?.name ?? p.name;
      nodes.push({ id: p.id, position: { x: cx - 80, y: cy - 22 }, data: { label }, className: `dp-node dp-node-project${focus === p.id ? ' dp-node-focus' : ''}${dropped ? ' dp-node-dropped' : ''}`, draggable: true });
      const around: { id: string; label: string; kind: 'org' | 'person' | 'file' }[] = [];
      if (p.organization) around.push({ id: `org:${p.organization.domain}`, label: p.organization.name, kind: 'org' });
      for (const person of p.people.slice(0, 4)) around.push({ id: `person:${person.email}`, label: person.name, kind: 'person' });
      for (const f of p.files.slice(0, 2)) around.push({ id: `file:${f.itemId}`, label: f.name, kind: 'file' });
      if (p.files.length > 2) around.push({ id: `files:${p.id}`, label: `+${p.files.length - 2} files`, kind: 'file' });
      around.forEach((a, j) => {
        // Satellites spread on the outer side of their project.
        const spread = Math.PI * 0.9;
        const t = around.length === 1 ? 0 : -spread / 2 + (spread * j) / (around.length - 1);
        const r = 150;
        const x = cx + Math.cos(angle + t) * r;
        const y = cy + Math.sin(angle + t) * r;
        const existing = a.kind === 'person' ? people.get(a.id) : undefined;
        if (!existing && !nodes.some((n) => n.id === a.id)) {
          nodes.push({ id: a.id, position: { x: x - 55, y: y - 14 }, data: { label: a.label }, className: `dp-node dp-node-${a.kind}`, draggable: true });
          if (a.kind === 'person') people.set(a.id, a.id);
        }
        edges.push({ id: `${p.id}-${a.id}`, source: p.id, target: a.id, className: focus === p.id ? 'dp-edge-focus' : undefined });
      });
    });
    return { nodes, edges };
  }, [proposals, choices, focus]);

  return (
    <ReactFlow nodes={nodes} edges={edges} defaultEdgeOptions={{ type: 'straight' }} fitView fitViewOptions={{ padding: 0.15 }} minZoom={0.2} maxZoom={1.6} nodesConnectable={false} elementsSelectable={false} proOptions={{ hideAttribution: true }} onNodeMouseEnter={(_e, n) => proposals.some((p) => p.id === n.id) && onFocus(n.id)}>
      <Background gap={24} size={1} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

/** The legend for the map's shapes, under it. */
function MapLegend() {
  return (
    <p className="dp-legend">
      <span>
        <FolderKanban size={12} /> Project
      </span>
      <span>
        <Building2 size={12} /> Company
      </span>
      <span>
        <Users size={12} /> Person
      </span>
      <span>
        <FileText size={12} /> File
      </span>
    </p>
  );
}
