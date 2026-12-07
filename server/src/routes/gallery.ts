import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../validate.js';
import { deleteMedia, getMedia, listMedia, setFavorite } from '../services/gallery.js';

/** The user's gallery / works history (images, videos, logos, designs produced by the AI tools). */
export const galleryRouter = Router();

galleryRouter.get('/', (req, res) => {
  const q = parse(
    z.object({
      kind: z.enum(['image', 'video', 'audio', 'logo', 'design']).optional(),
      source: z.string().max(40).optional(),
      favorite: z.enum(['1', 'true']).optional(),
      q: z.string().max(200).optional(),
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
    req.query,
  );
  res.json(listMedia(req.user!.id, { kind: q.kind, source: q.source, favorite: Boolean(q.favorite), search: q.q, before: q.before, limit: q.limit }));
});

galleryRouter.get('/:id', (req, res) => {
  res.json({ item: getMedia(req.user!.id, req.params.id) });
});

galleryRouter.patch('/:id', (req, res) => {
  const b = parse(z.object({ favorite: z.boolean() }), req.body);
  res.json({ item: setFavorite(req.user!.id, req.params.id, b.favorite) });
});

galleryRouter.delete('/:id', (req, res) => {
  deleteMedia(req.user!.id, req.params.id);
  res.json({ ok: true });
});
