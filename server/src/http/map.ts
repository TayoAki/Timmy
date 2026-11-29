/**
 * People › Map (ontology/map.ts): the people, companies, projects, files, meetings and open promises Timmy knows of,
 * and how they connect, for the caller's own workspace.
 *
 *   GET  /api/v1/map
 *   POST /api/v1/map/place-item     { item, project }       a file or meeting in a project, or in none (project: null)
 *   POST /api/v1/map/place-person   { email, company }      a person at a company (its domain), or at none (null)
 *   POST /api/v1/map/belongs        { subject, project, on } a person ('person:<email>') or company ('org:<domain>') in a project, or out of it
 * What the person says here wins over what Timmy works out (projects/belong.ts).
 */
import type { Hono } from 'hono';
import { workspaceMap } from '../ontology/map';
import { placeItem, placePerson, setBelongs } from '../projects/belong';
import { readState } from '../state/mutate';
import { ctxOf, requireRead, requireWorkspace, type Env } from './session';

export function mapRoutes(app: Hono<Env>): void {
  app.get('/api/v1/map', requireWorkspace, requireRead, async (c) => {
    const ctx = ctxOf(c);
    const { state } = await readState(ctx.workspaceId);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await workspaceMap(ctx.workspaceId, state));
  });

  const answer = <T extends { ok: boolean }>(c: { json: (b: unknown, s?: number) => Response }, r: T) =>
    r.ok ? c.json(r) : c.json({ error: (r as unknown as { error: string }).error }, (r as unknown as { status: number }).status);
  app.post('/api/v1/map/place-item', requireWorkspace, async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { item?: unknown; project?: unknown };
    return answer(c, await placeItem(ctxOf(c), b.item, b.project ?? null));
  });
  app.post('/api/v1/map/place-person', requireWorkspace, async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { email?: unknown; company?: unknown };
    return answer(c, await placePerson(ctxOf(c), b.email, b.company ?? null));
  });
  app.post('/api/v1/map/belongs', requireWorkspace, async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { subject?: unknown; project?: unknown; on?: unknown };
    return answer(c, await setBelongs(ctxOf(c), b.subject, b.project, b.on !== false));
  });
}
