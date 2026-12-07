import { api } from './api';

/** A gallery item (image, video, logo, design) produced by the AI tools — mirrors the server's MediaItem. */
export interface MediaItem {
  id: string;
  kind: 'image' | 'video' | 'audio' | 'logo' | 'design';
  source: string;
  prompt: string | null;
  meta: {
    style?: string;
    aspect?: string;
    size?: string;
    width?: number;
    height?: number;
    quality?: string;
    model?: string;
    action?: string;
    parentId?: string;
    finalPrompt?: string;
    duration?: number;
    scenes?: number;
    [k: string]: unknown;
  };
  favorite: boolean;
  createdAt: number;
  file: { id: string; name: string; mime: string; size: number; kind: string; url: string; createdAt: number };
  thumbUrl: string | null;
}

export interface ImageOptions {
  enabled: boolean;
  smartPrompt: boolean;
  model: string | null;
  styles: string[];
  aspects: { id: string; size: string }[];
  maxImages: number;
}

export const IMAGE_STYLE_LABELS: Record<string, [string, string]> = {
  auto: ['Auto', 'تلقائي'],
  realistic: ['Realistic', 'واقعي'],
  cartoon: ['Cartoon', 'كرتوني'],
  '3d': ['3D render', 'ثلاثي الأبعاد'],
  anime: ['Anime', 'أنمي'],
  cinematic: ['Cinematic', 'سينمائي'],
  'digital-art': ['Digital art', 'فن رقمي'],
  watercolor: ['Watercolor', 'ألوان مائية'],
  minimal: ['Minimal', 'بسيط'],
  product: ['Product photo', 'تصوير منتجات'],
};

export const ASPECT_LABELS: Record<string, [string, string]> = {
  '1:1': ['Square', 'مربع'],
  '3:2': ['Landscape', 'أفقي'],
  '2:3': ['Portrait', 'عمودي'],
  '16:9': ['Wide 16:9', 'عريض 16:9'],
  '9:16': ['Story 9:16', 'ستوري 9:16'],
  '4:3': ['Classic 4:3', 'كلاسيكي 4:3'],
  '3:4': ['Classic 3:4', 'كلاسيكي 3:4'],
  '1:1-hd': ['Square HD', 'مربع HD'],
  '16:9-hd': ['Wide HD', 'عريض HD'],
  '9:16-hd': ['Story HD', 'ستوري HD'],
};

export const mediaDownloadUrl = (m: MediaItem) => `${m.file.url}?download=1`;

export function ratioOf(m: Pick<MediaItem, 'meta'>): number {
  if (m.meta.width && m.meta.height) return m.meta.width / m.meta.height;
  const a = String(m.meta.aspect ?? '1:1').replace('-hd', '');
  const [w, h] = a.split(':').map(Number);
  return w && h ? w / h : 1;
}

export const setFavorite = (id: string, favorite: boolean) =>
  api<{ item: MediaItem }>(`/gallery/${id}`, { method: 'PATCH', body: { favorite } }).then((r) => r.item);
export const deleteMedia = (id: string) => api(`/gallery/${id}`, { method: 'DELETE' });
