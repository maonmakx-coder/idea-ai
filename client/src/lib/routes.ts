import type { ComponentType } from 'react';

type Loader = () => Promise<{ default: ComponentType<object> }>;

/**
 * Lazy page loaders, shared by the router (React.lazy) and the navigation (prefetch on hover/focus),
 * so a page's chunk is usually already downloaded by the time the user clicks.
 */
export const PAGE_LOADERS = {
  chat: () => import('../pages/Chat'),
  gallery: () => import('../pages/Gallery'),
  image: () => import('../pages/ImageStudio'),
  website: () => import('../pages/WebsiteBuilder'),
  design: () => import('../pages/DesignStudio'),
  video: () => import('../pages/VideoStudio'),
  videoAi: () => import('../pages/VideoGenerator'),
  office: () => import('../pages/Office'),
  windows: () => import('../pages/WindowsDev'),
  code: () => import('../pages/CodeWorkspace'),
  projects: () => import('../pages/Projects'),
  pricing: () => import('../pages/Pricing'),
  billing: () => import('../pages/Billing'),
  settings: () => import('../pages/Settings'),
  admin: () => import('../pages/Admin'),
} satisfies Record<string, Loader>;

export type PageKey = keyof typeof PAGE_LOADERS;

/** URL path → page key, for prefetching from links. */
export const PATH_PAGE: Record<string, string> = {
  '/chat': 'chat',
  '/tools': 'tools',
  '/gallery': 'gallery',
  '/history': 'history',
  '/image': 'image',
  '/website': 'website',
  '/design': 'design',
  '/logo': 'logo',
  '/remove-bg': 'removeBg',
  '/video': 'video',
  '/video-generator': 'videoAi',
  '/office': 'office',
  '/word': 'word',
  '/excel': 'excel',
  '/powerpoint': 'powerpoint',
  '/pdf': 'pdf',
  '/windows': 'windows',
  '/code': 'code',
  '/dev-assistant': 'devAssistant',
  '/writer': 'writer',
  '/projects': 'projects',
  '/pricing': 'pricing',
  '/billing': 'billing',
  '/settings': 'settings',
  '/admin': 'admin',
};

const started = new Set<string>();
export function prefetchPath(path: string) {
  const key = PATH_PAGE[path.split(/[?#]/)[0]];
  const load = key ? (PAGE_LOADERS as Record<string, Loader>)[key] : undefined;
  if (!key || !load || started.has(key)) return;
  started.add(key);
  // Failures are ignored: the real navigation will retry and surface the error.
  load().catch(() => started.delete(key));
}
