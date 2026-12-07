import { z } from 'zod';
import { badRequest } from '../errors.js';

export const fileSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(200)
    .refine((p) => !p.includes('..') && !p.startsWith('/') && !p.includes('\\') && /^[\w\-./ ]+$/.test(p), 'invalid path'),
  content: z.string().max(2_000_000),
});
export const filesSchema = z.array(fileSchema).max(300);
export type ProjectFile = z.infer<typeof fileSchema>;

/** Validate AI-produced file lists the same way as user-supplied ones. */
export function cleanFiles(files: ProjectFile[]): ProjectFile[] {
  const r = filesSchema.safeParse(
    files.map((f) => ({ path: f.path.replace(/^\.?\//, '').trim(), content: f.content })),
  );
  if (!r.success) throw badRequest('Generated files contained invalid paths');
  const seen = new Map<string, ProjectFile>();
  for (const f of r.data) seen.set(f.path, f);
  return [...seen.values()];
}

/** Merge AI edits (changed + deleted) into an existing file set. */
export function mergeFiles(base: ProjectFile[], changed: ProjectFile[], deleted: string[]) {
  const map = new Map(base.map((f) => [f.path, f]));
  for (const d of deleted) map.delete(d);
  for (const c of cleanFiles(changed)) map.set(c.path, c);
  return [...map.values()];
}
