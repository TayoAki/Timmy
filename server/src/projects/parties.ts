/**
 * Whose mail an address is, for finding projects and filing mail: the company the person is at, as the person said
 * (placement, kind 'company', projects/belong.ts) or as their address says, or the person themselves. And the files
 * and meetings the person put in a project, or in none.
 */
import type { Tx } from '../db/pool';
import { companyDomain } from '../ontology/ontology';

/** The companies people were put at: their address → 'org:<domain>', or null for "at no company". */
export async function companyOverrides(tx: Tx, workspaceId: string): Promise<Map<string, string | null>> {
  const { rows } = await tx.query(`select subject, target from placement where workspace_id = $1 and kind = 'company'`, [workspaceId]);
  return new Map(rows.map((r) => [(r.subject as string).slice(7), (r.target as string | null) ?? null]));
}

/** Files and meetings put in a project (or in none) by hand: item id → project id or null. */
export async function placedItems(tx: Tx, workspaceId: string): Promise<Map<string, string | null>> {
  const { rows } = await tx.query(`select subject, target from placement where workspace_id = $1 and kind = 'project'`, [workspaceId]);
  return new Map(rows.map((r) => [(r.subject as string).slice(5), (r.target as string | null) ?? null]));
}

/** Whose mail an address is, as a project key: the company the person is at (as the person said, or as the address says), or the person themselves. */
export function partyKey(email: string, overrides: Map<string, string | null>): string {
  const e = email.toLowerCase();
  if (overrides.has(e)) return overrides.get(e) ?? `person:${e}`;
  const d = companyDomain(e);
  return d ? `org:${d}` : `person:${e}`;
}
