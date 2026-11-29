import type { Viewport, XYPosition } from '@xyflow/react';

export type Project = { id: string; title: string; root_unit_id: string; head_root_version_id: string };
export type Unit = { id: string; title: string; unit_type: string };
export type VersionSummary = { id: string; unit_id: string; ordinal: number; title: string };
export type Version = VersionSummary & {
  kind: 'text' | 'composite'; operation: string; latex_source: string | null;
  wrapper_prefix: string; wrapper_suffix: string;
};
export type Slot = { child_version_id: string; separator_after: string };
export type Mode = 'composition' | 'history';
export type Layout = { positions: Record<string, XYPosition>; viewport?: Viewport };
export type Workspace = {
  unit: Unit; selected: Version; versions: VersionSummary[]; children: Unit[]; child_versions: VersionSummary[];
  edges: { parent_version_id: string; version_id: string }[]; slots: Slot[];
  layouts: Partial<Record<Mode, Layout>>;
};
export type Pdf = { id: string; root_version_id: string };
export type Build = Pdf & {
  status: 'queued' | 'running' | 'failed' | 'succeeded'; log: string;
  diagnostics: { line: number; message: string; locations: { version_id: string; slot_path: number[]; field: string; local_line: number; start_column: number }[] }[];
};

export async function api<T>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), signal: opts.signal,
    ...(opts.body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) }),
  });
  if (response.ok) return response.json();
  const body = await response.json().catch(() => ({}));
  throw new Error(typeof body.detail === 'string' ? body.detail : Array.isArray(body.detail)
    ? body.detail.map((error: { loc: string[]; msg: string }) => `${error.loc.join('.')}: ${error.msg}`).join('; ')
    : `Request failed (${response.status})`);
}
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
export const short = (id: string) => id.slice(0, 8);
export const versionLabel = (version: VersionSummary) => `V${version.ordinal} · ${version.title}`;
