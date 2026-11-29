/**
 * What belongs to what (server/src/projects/belong.ts, parties.ts, detect.ts matchExisting, apply.ts, ontology/map.ts):
 *   - a scan finds the same work as a project the workspace already has, offers what is new for it, adds it there when
 *     kept, and leaves out a group that is already all there;
 *   - a found group can be added to any of the workspace's projects, and a file moved before keeping stays where it was
 *     put, whatever Timmy's own linking says later;
 *   - one project merged into another: its threads, to-dos and invoices, its linked files and whose mail goes there;
 *     the first archived; refused into itself, into a closed one, by a read-only role, and as a plain command;
 *   - on the map: a file put in another project or in none stays there; a person put at a company counts as that
 *     company's on the map, in the next scan and for new mail; a person put in a project has their unfiled mail filed
 *     now and their new mail after, and taken out, it isn't;
 *   - only a role that may work can change any of it.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../../src/data/ws-types';
import type { WorkspaceMap } from '../src/ontology/map';
import { linkFilesToProjects } from '../src/projects/file-links';
import type { Scan } from '../src/projects/scan';
import { addMember, boot, connectApp, connectGmail, fake, jobs, model, newWorkspace, rows, task, type Client } from './helpers';

let w: Client;
let box: { connectionId: string; account: string };

const deliver = async (from: string, subject: string, extra: { to?: string[] } = {}) => {
  const d = fake().deliver(box.account, { from, subject, body: 'Could you take a look at this?', ...(extra.to ? { to: extra.to } : {}) });
  await (await boot()).request('/api/hooks/composio', { method: 'POST', headers: d.webhook.headers, body: d.webhook.body });
};
const scan = async () => {
  expect((await w.request('POST', '/api/v1/projects/detect', {})).status).toBe(200);
  await jobs().drain();
  return (await w.json<{ scan: Scan }>('GET', '/api/v1/projects/detect')).scan;
};
const apply = async (scanId: string, choices: unknown[], moves: unknown[] = []) => {
  const r = await w.request('POST', `/api/v1/projects/detect/${scanId}/apply`, { choices, moves });
  return { status: r.status, body: (await r.json()) as { created?: { id: string; name: string; threads: number }[]; added?: { id: string; name: string; threads: number }[]; error?: string } };
};
const project = (id: string, num: string, name: string, extra: Partial<Project> = {}): Project => ({ id, num, name, color: 'var(--c-blue)', status: 'active', folder: `f02-${num}`, sources: [], ...extra });
const addProject = async (p: Project) => {
  const out = await w.cmd({ type: 'ws', ops: [{ op: 'put', col: 'folders', item: { id: p.folder, num: p.num, name: p.name, parent: 'f02', color: p.color } }, { op: 'put', col: 'projects', item: p }] });
  expect(out.ok).toBe(true);
};
const map = () => w.json<WorkspaceMap>('GET', '/api/v1/map');

async function seed() {
  await deliver('Dana Whitfield <dana@acme.test>', 'Website redesign kickoff');
  await deliver('Sam Rivera <sam@acme.test>', 'Homepage wireframes');
  await deliver('Dana Whitfield <dana@acme.test>', 'Redesign budget question');
  await deliver('Lee Park <lee@northwind.test>', 'Northwind renewal terms');
  await deliver('Lee Park <lee@northwind.test>', 'Renewal: signed order form');
  await deliver('Jo Freelancer <jo.design@gmail.com>', 'Logo sketches');
  await deliver('Jo Freelancer <jo.design@gmail.com>', 'Logo round two');
  await jobs().drain();
}

beforeAll(async () => {
  await boot();
});
beforeEach(async () => {
  model().reset();
  jobs().queue = [];
  w = await newWorkspace('Belong');
  box = await connectGmail(w, 'me@mycompany.test');
  await jobs().drain();
});

describe('a scan and the projects the workspace has', () => {
  it('finds the same work as a project made by hand, adds what is new to it, and next time leaves it out', async () => {
    await seed();
    await addProject(project('acme-site', '10', 'Acme website', { client: 'Acme' }));
    const s = await scan();
    const acme = s.proposals.find((p) => p.keys[0] === 'org:acme.test')!;
    expect(acme).toMatchObject({ existing: { id: 'acme-site', name: 'Acme website' }, name: 'Acme website', fresh: 3 });
    // A new group isn't matched to it.
    expect(s.proposals.find((p) => p.keys[0] === 'org:northwind.test')!.existing).toBeUndefined();
    const r = await apply(s.id, [{ id: acme.id, keep: true, into: 'project:acme-site' }]);
    expect(r.status).toBe(200);
    expect(r.body.created).toEqual([]);
    expect(r.body.added).toEqual([{ id: 'acme-site', name: 'Acme website', threads: 3, files: 0, meetings: 0 }]);
    const state = await w.state();
    expect(Object.keys(state.ws.projects)).toEqual(['acme-site']);
    expect(state.threads.filter((t) => t.project === 'acme-site').map((t) => t.subject).sort()).toEqual(['Homepage wireframes', 'Redesign budget question', 'Website redesign kickoff']);
    expect(await rows(`select key from project_key where workspace_id = $1 and project_id = 'acme-site'`, [w.workspaceId])).toEqual([{ key: 'org:acme.test' }]);
    expect(state.activity[0]!.text).toMatch(/added to Acme website/);
    // Scanned again: Acme is all in the project already, so it isn't offered again.
    const again = await scan();
    expect(again.proposals.some((p) => p.keys[0] === 'org:acme.test')).toBe(false);
    expect(again.looked.known).toBe(1);
  });

  it('adds a group to any of the workspace’s projects; a file moved before keeping stays where it was put', async () => {
    const drive = await connectApp(w, 'gdrive', 'me@mycompany.test');
    fake().addFile(drive.account, { name: 'Acme redesign brief', owner: 'dana@acme.test', modifiedTime: new Date().toISOString() });
    fake().addFile(drive.account, { name: 'Acme old invoice scan', owner: 'dana@acme.test', modifiedTime: new Date().toISOString() });
    await jobs().drain();
    await seed();
    await addProject(project('north', '11', 'Renewals'));
    const s = await scan();
    const acme = s.proposals.find((p) => p.keys[0] === 'org:acme.test')!;
    const north = s.proposals.find((p) => p.keys[0] === 'org:northwind.test')!;
    const brief = acme.files.find((f) => f.name === 'Acme redesign brief')!;
    const old = acme.files.find((f) => f.name === 'Acme old invoice scan')!;
    const r = await apply(
      s.id,
      [
        { id: acme.id, keep: true },
        { id: north.id, keep: true, into: 'project:north' },
      ],
      [
        { item: brief.itemId, to: 'project:north' },
        { item: old.itemId, to: null },
      ],
    );
    expect(r.status).toBe(200);
    expect(r.body.added!.map((a) => [a.id, a.threads])).toEqual([['north', 2]]);
    const acmeId = r.body.created![0]!.id;
    const linked = async (id: string) => (await rows<{ item_id: string }>(`select item_id from project_link where workspace_id = $1 and project_id = $2`, [w.workspaceId, id])).map((x) => x.item_id);
    expect(await linked('north')).toEqual([brief.itemId]);
    expect(await linked(acmeId)).not.toContain(old.itemId);
    // Timmy's own linking, which would put both with Acme by their owner and name, leaves them where they were put.
    await linkFilesToProjects(w.workspaceId);
    expect(await linked('north')).toEqual([brief.itemId]);
    expect(await linked(acmeId)).toEqual([]);
    expect(await rows(`select subject, target from placement where workspace_id = $1 order by target nulls first`, [w.workspaceId])).toEqual([
      { subject: `item:${old.itemId}`, target: null },
      { subject: `item:${brief.itemId}`, target: 'north' },
    ]);
    // Only into a project that is open.
    const s2 = await scan();
    expect((await apply(s2.id, [{ id: s2.proposals[0]!.id, keep: true, into: 'project:nope' }])).status).toBe(400);
  });
});

describe('merging two projects', () => {
  it('moves the threads, to-dos, invoices, linked files and whose mail it is, and archives the first', async () => {
    await seed();
    const s = await scan();
    const r = await apply(s.id, [
      { id: s.proposals.find((p) => p.keys[0] === 'org:acme.test')!.id, keep: true, name: 'Acme website' },
      { id: s.proposals.find((p) => p.keys[0] === 'person:jo.design@gmail.com')!.id, keep: true, name: 'Logo work' },
    ]);
    const [acme, logo] = r.body.created!;
    await w.cmd({ type: 'ws', ops: [{ op: 'put', col: 'tasks', item: task('t-logo', 'Pick a logo', { project: logo!.id }) }] });
    await w.cmd({ type: 'newInvoice', kind: 'invoice', id: 'inv-logo', project: logo!.id });
    // As a plain command it is refused: the route moves what the server keeps too.
    expect((await w.cmd({ type: 'mergeProject', from: logo!.id, into: acme!.id })).ok).toBe(false);
    const res = await w.request('POST', `/api/v1/projects/${logo!.id}/merge`, { into: acme!.id });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { moved: string }).moved).toBe('2 threads, 1 to-do, 1 page and file and 1 invoice');
    const state = await w.state();
    expect(state.ws.projects[logo!.id]).toMatchObject({ status: 'archived', mergedInto: acme!.id });
    expect(state.ws.folders[state.ws.projects[logo!.id]!.folder]!.parent).toBe('f99');
    expect(state.threads.filter((t) => t.project === acme!.id)).toHaveLength(5);
    expect(state.ws.tasks['t-logo']!.project).toBe(acme!.id);
    expect(state.ws.invoices['inv-logo']!.project).toBe(acme!.id);
    expect((await rows(`select key from project_key where workspace_id = $1 and project_id = $2 order by key`, [w.workspaceId, acme!.id])).map((x) => x.key)).toEqual(['org:acme.test', 'person:jo.design@gmail.com']);
    expect(await rows(`select 1 from project_key where workspace_id = $1 and project_id = $2`, [w.workspaceId, logo!.id])).toEqual([]);
    // Jo's new mail now goes to Acme website.
    await deliver('Jo Freelancer <jo.design@gmail.com>', 'Logo final files');
    await jobs().drain();
    expect((await w.state()).threads.find((t) => t.subject === 'Logo final files')!.project).toBe(acme!.id);
    // Not into itself, not into a closed one, and not by a role that can't work.
    expect((await w.request('POST', `/api/v1/projects/${acme!.id}/merge`, { into: acme!.id })).status).toBe(400);
    expect((await w.request('POST', `/api/v1/projects/${acme!.id}/merge`, { into: logo!.id })).status).toBe(400);
    const revops = await addMember(w.workspaceId, 'revops');
    expect((await revops.request('POST', `/api/v1/projects/${acme!.id}/merge`, { into: logo!.id })).status).toBe(403);
  });
});

describe('changing what belongs to what on the map', () => {
  it('a file put in another project, or in none, stays there', async () => {
    const drive = await connectApp(w, 'gdrive', 'me@mycompany.test');
    fake().addFile(drive.account, { name: 'Acme redesign brief', owner: 'dana@acme.test', modifiedTime: new Date().toISOString() });
    await jobs().drain();
    await seed();
    const s = await scan();
    const r = await apply(s.id, [
      { id: s.proposals.find((p) => p.keys[0] === 'org:acme.test')!.id, keep: true },
      { id: s.proposals.find((p) => p.keys[0] === 'org:northwind.test')!.id, keep: true },
    ]);
    const [acme, north] = r.body.created!;
    const file = (await map()).nodes.find((n) => n.type === 'file' && n.label === 'Acme redesign brief')!;
    expect((await map()).edges.some((e) => e.kind === 'linked' && [e.source, e.target].includes(`project:${acme!.id}`) && [e.source, e.target].includes(file.id))).toBe(true);
    expect((await w.request('POST', '/api/v1/map/place-item', { item: file.ref, project: north!.id })).status).toBe(200);
    const moved = await map();
    expect(moved.edges.filter((e) => e.kind === 'linked' && [e.source, e.target].includes(file.id)).map((e) => (e.source === file.id ? e.target : e.source))).toEqual([`project:${north!.id}`]);
    expect((await w.request('POST', '/api/v1/map/place-item', { item: file.ref, project: null })).status).toBe(200);
    await linkFilesToProjects(w.workspaceId);
    expect(await rows(`select 1 from project_link where workspace_id = $1 and item_id = $2`, [w.workspaceId, file.ref])).toEqual([]);
    expect((await w.request('POST', '/api/v1/map/place-item', { item: 'item_nope', project: null })).status).toBe(404);
    expect((await w.request('POST', '/api/v1/map/place-item', { item: file.ref, project: 'closed-or-not-there' })).status).toBe(400);
    const revops = await addMember(w.workspaceId, 'revops');
    expect((await revops.request('POST', '/api/v1/map/place-item', { item: file.ref, project: north!.id })).status).toBe(403);
  });

  it('a person put at a company counts as that company’s: on the map, in the next scan, and for their new mail', async () => {
    await seed();
    const s = await scan();
    const acme = (await apply(s.id, [{ id: s.proposals.find((p) => p.keys[0] === 'org:acme.test')!.id, keep: true, name: 'Acme website' }])).body.created![0]!;
    expect((await w.request('POST', '/api/v1/map/place-person', { email: 'jo.design@gmail.com', company: 'https://www.acme.test/' })).status).toBe(200);
    const m = await map();
    expect(m.nodes.find((n) => n.id === 'person:jo.design@gmail.com')).toMatchObject({ company: 'company:acme.test', placed: true });
    expect(m.edges.some((e) => e.kind === 'works_at' && e.source === 'person:jo.design@gmail.com' && e.target === 'company:acme.test')).toBe(true);
    // Next scan: Jo's threads are Acme's, and Acme's are already in the project, so Jo's are what is new for it.
    const again = await scan();
    expect(again.proposals.some((p) => p.keys[0] === 'person:jo.design@gmail.com')).toBe(false);
    expect(again.proposals.find((p) => p.keys[0] === 'org:acme.test')).toMatchObject({ existing: { id: acme.id }, fresh: 2 });
    // New mail from Jo goes to Acme's project.
    await deliver('Jo Freelancer <jo.design@gmail.com>', 'Logo final files');
    await jobs().drain();
    expect((await w.state()).threads.find((t) => t.subject === 'Logo final files')!.project).toBe(acme.id);
    // At no company: their own again.
    expect((await w.request('POST', '/api/v1/map/place-person', { email: 'dana@acme.test', company: null })).status).toBe(200);
    expect((await map()).nodes.find((n) => n.id === 'person:dana@acme.test')).toMatchObject({ placed: true });
    expect((await map()).nodes.find((n) => n.id === 'person:dana@acme.test')!.company).toBeUndefined();
    expect((await w.request('POST', '/api/v1/map/place-person', { email: 'not-an-address', company: 'acme.test' })).status).toBe(400);
    expect((await w.request('POST', '/api/v1/map/place-person', { email: 'jo.design@gmail.com', company: 'not a domain' })).status).toBe(400);
  });

  it('a person put in a project has their unfiled mail filed now and their new mail after; taken out, it isn’t', async () => {
    await seed();
    const s = await scan();
    const north = (await apply(s.id, [{ id: s.proposals.find((p) => p.keys[0] === 'org:northwind.test')!.id, keep: true }])).body.created![0]!;
    const put = await w.json<{ filed: number }>('POST', '/api/v1/map/belongs', { subject: 'person:jo.design@gmail.com', project: north.id, on: true });
    expect(put.filed).toBe(2);
    let state = await w.state();
    expect(state.threads.filter((t) => t.project === north.id).map((t) => t.subject).sort()).toEqual(['Logo round two', 'Logo sketches', 'Northwind renewal terms', 'Renewal: signed order form']);
    // Only their own threads were filed: Acme's stay where they were.
    expect(state.threads.find((t) => t.subject === 'Website redesign kickoff')!.project).toBeUndefined();
    expect((await map()).nodes.find((n) => n.id === 'person:jo.design@gmail.com')!.claims).toEqual([north.id]);
    expect((await w.request('POST', '/api/v1/map/belongs', { subject: 'person:jo.design@gmail.com', project: north.id, on: false })).status).toBe(200);
    await deliver('Jo Freelancer <jo.design@gmail.com>', 'Logo final files');
    await jobs().drain();
    state = await w.state();
    expect(state.threads.find((t) => t.subject === 'Logo final files')!.project).toBeUndefined();
    // What was filed stays: moving it out is the person's call, thread by thread.
    expect(state.threads.find((t) => t.subject === 'Logo sketches')!.project).toBe(north.id);
    expect((await w.request('POST', '/api/v1/map/belongs', { subject: 'nobody', project: north.id, on: true })).status).toBe(400);
    expect((await w.request('POST', '/api/v1/map/belongs', { subject: 'org:acme.test', project: 'nope', on: true })).status).toBe(400);
  });

  it('a project that claims the person wins over one that claims their company', async () => {
    await seed();
    const s = await scan();
    const r = await apply(s.id, [
      { id: s.proposals.find((p) => p.keys[0] === 'org:acme.test')!.id, keep: true, name: 'Acme website' },
      { id: s.proposals.find((p) => p.keys[0] === 'org:northwind.test')!.id, keep: true },
    ]);
    const [acme, north] = r.body.created!;
    // Jo is at Acme (so Acme's project claims her mail), and is also put in Northwind's project herself.
    await w.request('POST', '/api/v1/map/place-person', { email: 'jo.design@gmail.com', company: 'acme.test' });
    const put = await w.json<{ filed: number }>('POST', '/api/v1/map/belongs', { subject: 'person:jo.design@gmail.com', project: north!.id, on: true });
    expect(put.filed).toBe(2);
    await deliver('Jo Freelancer <jo.design@gmail.com>', 'Logo final files');
    await deliver('Sam Rivera <sam@acme.test>', 'Footer links');
    await jobs().drain();
    const state = await w.state();
    expect(state.threads.find((t) => t.subject === 'Logo final files')!.project).toBe(north!.id);
    // Her colleagues at Acme still go to Acme's.
    expect(state.threads.find((t) => t.subject === 'Footer links')!.project).toBe(acme!.id);
  });
});
