/**
 * Motion & micro-interaction helpers shared by every page.
 * Everything here is progressive: it respects prefers-reduced-motion and degrades to no-ops.
 */

export const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const RIPPLE_SELECTOR = '.btn, .send-btn, .chip, .tab, .nav-item, .starter, [data-ripple]';
const SPOT_SELECTOR = '.spot, .tool-card, .tool-link, .starter';

let installed = false;

/** Global, delegated listeners: one pointerdown for ripples and one rAF-throttled pointermove for spotlights. */
export function installInteractions() {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  if ('IntersectionObserver' in window) document.documentElement.classList.add('js-reveal');

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || reducedMotion()) return;
      const el = (e.target as Element | null)?.closest?.(RIPPLE_SELECTOR) as HTMLElement | null;
      if (!el || el.matches(':disabled, [aria-disabled="true"]')) return;
      const r = el.getBoundingClientRect();
      const size = Math.max(r.width, r.height) * 2.2;
      const s = document.createElement('span');
      s.className = 'ripple';
      s.style.width = s.style.height = `${size}px`;
      s.style.left = `${e.clientX - r.left - size / 2}px`;
      s.style.top = `${e.clientY - r.top - size / 2}px`;
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      el.appendChild(s);
      s.addEventListener('animationend', () => s.remove(), { once: true });
      setTimeout(() => s.remove(), 1000);
    },
    { passive: true },
  );

  let frame = 0;
  let last: PointerEvent | null = null;
  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse') return;
      last = e;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const ev = last!;
        const el = (ev.target as Element | null)?.closest?.(SPOT_SELECTOR) as HTMLElement | null;
        if (!el) return;
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${ev.clientX - r.left}px`);
        el.style.setProperty('--my', `${ev.clientY - r.top}px`);
        if (el.dataset.tilt !== undefined && !reducedMotion()) {
          const px = (ev.clientX - r.left) / r.width - 0.5;
          const py = (ev.clientY - r.top) / r.height - 0.5;
          el.style.transform = `perspective(900px) rotateX(${(-py * 6).toFixed(2)}deg) rotateY(${(px * 8).toFixed(2)}deg) translateY(-4px)`;
        }
      });
    },
    { passive: true },
  );
  document.addEventListener(
    'pointerout',
    (e) => {
      const el = (e.target as Element | null)?.closest?.('[data-tilt]') as HTMLElement | null;
      if (el && !el.contains(e.relatedTarget as Node | null)) el.style.transform = '';
    },
    { passive: true },
  );
}

let io: IntersectionObserver | null = null;
/** Adds `.in` once the element scrolls into view (used by <Reveal>). Returns a cleanup function. */
export function observeReveal(el: Element | null) {
  if (!el) return () => {};
  if (!('IntersectionObserver' in window) || reducedMotion()) {
    el.classList.add('in');
    return () => {};
  }
  io ??= new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (en.isIntersecting) {
          en.target.classList.add('in');
          io!.unobserve(en.target);
        }
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
  );
  io.observe(el);
  return () => io?.unobserve(el);
}

const CONFETTI = ['#8b5cf6', '#22d3ee', '#ec4899', '#f59e0b', '#22c55e', '#6366f1', '#ffffff'];
/** A short celebratory burst for real successes (export finished, payment confirmed, publish...). */
export function celebrate(origin?: { x: number; y: number } | Element | null) {
  if (typeof document === 'undefined' || reducedMotion()) return;
  let x = window.innerWidth / 2;
  let y = window.innerHeight / 3;
  if (origin instanceof Element) {
    const r = origin.getBoundingClientRect();
    x = r.left + r.width / 2;
    y = r.top + r.height / 2;
  } else if (origin) {
    x = origin.x;
    y = origin.y;
  }
  const frag = document.createDocumentFragment();
  const pieces: HTMLElement[] = [];
  for (let i = 0; i < 34; i++) {
    const p = document.createElement('i');
    p.className = 'confetti-piece';
    const angle = Math.random() * Math.PI * 2;
    const dist = 90 + Math.random() * 190;
    p.style.setProperty('--x', `${x}px`);
    p.style.setProperty('--y', `${y}px`);
    p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    p.style.setProperty('--dy', `${Math.sin(angle) * dist + 120}px`);
    p.style.setProperty('--r', `${Math.random() * 720 - 360}deg`);
    p.style.setProperty('--c', CONFETTI[i % CONFETTI.length]);
    p.style.animationDelay = `${Math.random() * 90}ms`;
    if (i % 3 === 0) p.style.borderRadius = '50%';
    frag.appendChild(p);
    pieces.push(p);
  }
  document.body.appendChild(frag);
  setTimeout(() => pieces.forEach((p) => p.remove()), 1700);
}

/** Restarts a CSS animation class on an element (e.g. `.shake` on a failed form). */
export function replayClass(el: Element | null, cls = 'shake') {
  if (!el) return;
  el.classList.remove(cls);
  void (el as HTMLElement).offsetWidth;
  el.classList.add(cls);
}
