import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Palette, Image as ImageIcon, Sparkles, Download, Wand2, Type, Square, Circle, Trash2, Layers, Save, Eraser, Package,
  RotateCw, FlipHorizontal, SlidersHorizontal, ArrowUp, ArrowDown, ImagePlus, Stamp,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import { api, uploadFiles, type Project, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { downloadBlob, fileUrl } from '../lib/download';
import { designToSvg, ensureFonts, FONTS, FORMATS, loadImage, newId, renderDesign, type Design, type DesignElement } from '../lib/canvas';
import { AttachButton } from '../components/Attachments';
import { Button, Card, Empty, Field, PageHeader, Tabs } from '../components/ui';

type Tab = 'canvas' | 'image' | 'brand' | 'photo';

export default function DesignStudio() {
  const { tr } = useI18n();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(params.get('project') ? 'canvas' : 'canvas');
  return (
    <div className="page wide">
      <PageHeader icon={<Palette />} title={tr('AI Graphic Design Studio', 'استوديو التصميم بالذكاء الاصطناعي')} subtitle={tr('Ads, social posts, banners, business cards, brochures, logos, AI images and photo editing.', 'إعلانات ومنشورات وبنرات وبطاقات عمل وبروشورات وشعارات وصور بالذكاء الاصطناعي وتحرير الصور.')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'canvas', label: tr('Design editor', 'محرر التصاميم'), icon: <Layers size={15} /> },
        { id: 'image', label: tr('AI images', 'صور بالذكاء الاصطناعي'), icon: <ImageIcon size={15} /> },
        { id: 'brand', label: tr('Logo & brand', 'الشعار والهوية'), icon: <Stamp size={15} /> },
        { id: 'photo', label: tr('Photo editor', 'محرر الصور'), icon: <SlidersHorizontal size={15} /> },
      ]} />
      <div className="tab-body">
        {tab === 'canvas' && <CanvasDesigner />}
        {tab === 'image' && <ImageGenerator />}
        {tab === 'brand' && <BrandStudio />}
        {tab === 'photo' && <PhotoEditor />}
      </div>
    </div>
  );
}

/* ------------------------------ Canvas designer ------------------------------ */

const blankDesign = (w: number, h: number): Design => ({ width: w, height: h, background: { color1: '#1e1b4b', color2: '#7c3aed', angle: 135 }, elements: [] });

function CanvasDesigner() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [format, setFormat] = useState<string>(FORMATS[0].id);
  const [design, setDesign] = useState<Design>(() => blankDesign(1080, 1080));
  const [selected, setSelected] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [imgBusy, setImgBusy] = useState(false);
  const [imagePrompt, setImagePrompt] = useState('');
  const [projectId, setProjectId] = useState<string | null>(params.get('project'));
  const [title, setTitle] = useState(tr('Untitled design', 'تصميم بدون عنوان'));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.4);
  const heights = useRef<Record<string, number>>({});
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);

  useEffect(() => {
    const id = params.get('project');
    if (!id) return;
    api<{ project: Project<{ design: Design; format: string }> }>(`/projects/${id}`).then((r) => {
      if (r.project.type !== 'design') return;
      setDesign(r.project.data.design);
      setFormat(r.project.data.format);
      setTitle(r.project.title);
      setProjectId(r.project.id);
    }).catch(() => {});
  }, [params]);

  useEffect(() => {
    const fit = () => {
      const el = wrapRef.current;
      if (!el) return;
      setScale(Math.min((el.clientWidth - 24) / design.width, (Math.max(420, window.innerHeight - 330)) / design.height, 1));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [design.width, design.height]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await ensureFonts([...new Set(design.elements.filter((e) => e.type === 'text').map((e) => e.fontFamily))]);
      if (cancelled || !canvasRef.current) return;
      heights.current = await renderDesign(canvasRef.current, design, scale * (window.devicePixelRatio || 1), selected);
      canvasRef.current.style.width = `${design.width * scale}px`;
      canvasRef.current.style.height = `${design.height * scale}px`;
    })();
    return () => { cancelled = true; };
  }, [design, scale, selected]);

  const sel = design.elements.find((e) => e.id === selected) ?? null;
  const update = (id: string, patch: Partial<DesignElement>) => setDesign((d) => ({ ...d, elements: d.elements.map((e) => (e.id === id ? { ...e, ...patch } : e)) }));
  const add = (type: DesignElement['type'], extra: Partial<DesignElement> = {}) => {
    const e: DesignElement = {
      id: newId(), type, x: design.width * 0.1, y: design.height * 0.1, w: design.width * 0.5, h: type === 'text' ? 80 : design.height * 0.25,
      text: type === 'text' ? tr('Your text here', 'اكتب النص هنا') : '', fontSize: Math.round(design.width / 16), fontWeight: '700',
      fontFamily: lang === 'ar' ? 'Cairo' : 'Poppins', color: '#ffffff', fill: '#8b5cf6', align: lang === 'ar' ? 'right' : 'left', radius: 16, opacity: 1, ...extra,
    };
    setDesign((d) => ({ ...d, elements: [...d.elements, e] }));
    setSelected(e.id);
  };

  const pointer = (ev: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: (ev.clientX - rect.left) / scale, y: (ev.clientY - rect.top) / scale };
  };
  const hit = (x: number, y: number) =>
    [...design.elements].reverse().find((e) => {
      const h = e.type === 'text' ? heights.current[e.id] ?? e.h : e.h;
      return x >= e.x && x <= e.x + e.w && y >= e.y && y <= e.y + h;
    });

  const changeFormat = (id: string) => {
    const f = FORMATS.find((x) => x.id === id)!;
    setFormat(id);
    setDesign((d) => {
      const sx = f.w / d.width;
      const sy = f.h / d.height;
      return { ...d, width: f.w, height: f.h, elements: d.elements.map((e) => ({ ...e, x: e.x * sx, y: e.y * sy, w: e.w * sx, h: e.h * sy, fontSize: Math.round(e.fontSize * Math.min(sx, sy)) })) };
    });
  };

  const aiLayout = async () => {
    const f = FORMATS.find((x) => x.id === format)!;
    setBusy(true);
    try {
      const r = await api<{ layout: { title: string; background: Design['background']; elements: Omit<DesignElement, 'id'>[]; imagePrompt: string } }>('/design/layout', {
        body: { format: f.en, width: f.w, height: f.h, prompt, lang }, ai: true,
      });
      setDesign({ width: f.w, height: f.h, background: r.layout.background, elements: r.layout.elements.map((e) => ({ ...e, id: newId() })) });
      setTitle(r.layout.title || title);
      setImagePrompt(r.layout.imagePrompt);
      setSelected(null);
      toast('success', tr('Design created — click elements to edit', 'تم إنشاء التصميم — انقر على العناصر لتعديلها'));
    } finally {
      setBusy(false);
    }
  };

  const aiImage = async (asBackground: boolean) => {
    if (!imagePrompt.trim()) return;
    setImgBusy(true);
    try {
      const size = design.width > design.height * 1.2 ? '1536x1024' : design.height > design.width * 1.2 ? '1024x1536' : '1024x1024';
      const r = await api<{ file: UploadedFile }>('/design/image', { body: { prompt: imagePrompt, size, style: 'ad' }, ai: true });
      if (asBackground) setDesign((d) => ({ ...d, background: { ...d.background, imageUrl: r.file.url, imageOpacity: 0.55 } }));
      else add('image', { src: r.file.url, w: design.width * 0.5, h: design.width * 0.5 });
    } finally {
      setImgBusy(false);
    }
  };

  const exportAs = async (kind: 'png' | 'jpg' | 'svg' | 'pdf') => {
    const name = title.replace(/[^\p{L}\p{N}_-]+/gu, '-');
    if (kind === 'svg') return downloadBlob(new Blob([await designToSvg(design)], { type: 'image/svg+xml' }), `${name}.svg`);
    const c = document.createElement('canvas');
    await renderDesign(c, design, 1, null);
    if (kind === 'pdf') {
      const pdf = new jsPDF({ orientation: design.width > design.height ? 'landscape' : 'portrait', unit: 'px', format: [design.width, design.height], hotfixes: ['px_scaling'] });
      pdf.addImage(c.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, design.width, design.height);
      return pdf.save(`${name}.pdf`);
    }
    c.toBlob((b) => b && downloadBlob(b, `${name}.${kind}`), kind === 'png' ? 'image/png' : 'image/jpeg', 0.95);
  };

  const save = async () => {
    const c = document.createElement('canvas');
    await renderDesign(c, design, 320 / Math.max(design.width, design.height), null);
    const thumbnail = c.toDataURL('image/jpeg', 0.7);
    const body = { type: 'design', title, data: { design, format }, thumbnail };
    const r = projectId
      ? await api<{ project: Project }>(`/projects/${projectId}`, { method: 'PUT', body })
      : await api<{ project: Project }>('/projects', { body });
    setProjectId(r.project.id);
    setParams({ project: r.project.id }, { replace: true });
    toast('success', tr('Design saved', 'تم حفظ التصميم'));
  };

  return (
    <div className="designer">
      <aside className="designer-side stack">
        <Card title={tr('AI design', 'تصميم بالذكاء الاصطناعي')}>
          <div className="stack">
            <Field label={tr('Format', 'المقاس')}>
              <select value={format} onChange={(e) => changeFormat(e.target.value)}>
                {FORMATS.map((f) => <option key={f.id} value={f.id}>{lang === 'ar' ? f.ar : f.en} — {f.w}×{f.h}</option>)}
              </select>
            </Field>
            <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tr('e.g. Ramadan sale ad for a perfume store, 30% off, elegant gold & navy', 'مثال: إعلان تخفيضات رمضان لمتجر عطور، خصم 30٪، ألوان ذهبية وكحلية')} />
            <Button icon={<Sparkles size={16} />} loading={busy} disabled={prompt.trim().length < 3} onClick={aiLayout}>{tr('Generate design', 'إنشاء التصميم')}</Button>
            <Field label={tr('AI image for this design', 'صورة بالذكاء الاصطناعي للتصميم')}>
              <textarea rows={2} value={imagePrompt} onChange={(e) => setImagePrompt(e.target.value)} placeholder={tr('Describe an image…', 'صف الصورة…')} />
            </Field>
            <div className="row gap-s wrap">
              <Button size="sm" variant="secondary" loading={imgBusy} disabled={!imagePrompt.trim()} icon={<ImagePlus size={14} />} onClick={() => aiImage(true)}>{tr('As background', 'كخلفية')}</Button>
              <Button size="sm" variant="secondary" loading={imgBusy} disabled={!imagePrompt.trim()} icon={<ImageIcon size={14} />} onClick={() => aiImage(false)}>{tr('As element', 'كعنصر')}</Button>
            </div>
          </div>
        </Card>
        <Card title={tr('Background', 'الخلفية')}>
          <div className="row gap-s wrap">
            <input type="color" value={design.background.color1} onChange={(e) => setDesign({ ...design, background: { ...design.background, color1: e.target.value } })} />
            <input type="color" value={design.background.color2} onChange={(e) => setDesign({ ...design, background: { ...design.background, color2: e.target.value } })} />
            <input type="range" min={0} max={360} value={design.background.angle} onChange={(e) => setDesign({ ...design, background: { ...design.background, angle: Number(e.target.value) } })} />
            {design.background.imageUrl && <Button size="sm" variant="ghost" onClick={() => setDesign({ ...design, background: { ...design.background, imageUrl: undefined } })}>{tr('Remove image', 'إزالة الصورة')}</Button>}
          </div>
          {design.background.imageUrl && (
            <Field label={tr('Image opacity', 'شفافية الصورة')}>
              <input type="range" min={0} max={1} step={0.05} value={design.background.imageOpacity ?? 1} onChange={(e) => setDesign({ ...design, background: { ...design.background, imageOpacity: Number(e.target.value) } })} />
            </Field>
          )}
        </Card>
      </aside>

      <section className="designer-stage">
        <div className="row gap-s wrap stage-bar">
          <input className="title-input" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Button size="sm" variant="secondary" icon={<Type size={14} />} onClick={() => add('text')}>{tr('Text', 'نص')}</Button>
          <Button size="sm" variant="secondary" icon={<Square size={14} />} onClick={() => add('rect')}>{tr('Shape', 'شكل')}</Button>
          <Button size="sm" variant="secondary" icon={<Circle size={14} />} onClick={() => add('circle', { w: 200, h: 200 })}>{tr('Circle', 'دائرة')}</Button>
          <AttachButton accept="image/*" multiple={false} label={tr('Image', 'صورة')} onUploaded={(f) => add('image', { src: f[0].url })} />
          <div className="grow" />
          <Button size="sm" variant="secondary" icon={<Save size={14} />} onClick={save}>{tr('Save', 'حفظ')}</Button>
          {(['png', 'jpg', 'svg', 'pdf'] as const).map((k) => <Button key={k} size="sm" variant="ghost" icon={<Download size={14} />} onClick={() => exportAs(k)}>{k.toUpperCase()}</Button>)}
        </div>
        <div className="stage" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className="design-canvas"
            onPointerDown={(ev) => {
              const p = pointer(ev);
              const h = hit(p.x, p.y);
              setSelected(h?.id ?? null);
              if (h) {
                drag.current = { id: h.id, dx: p.x - h.x, dy: p.y - h.y };
                (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
              }
            }}
            onPointerMove={(ev) => {
              if (!drag.current) return;
              const p = pointer(ev);
              update(drag.current.id, { x: Math.round(p.x - drag.current.dx), y: Math.round(p.y - drag.current.dy) });
            }}
            onPointerUp={() => (drag.current = null)}
          />
        </div>
      </section>

      <aside className="designer-props">
        <Card title={tr('Properties', 'الخصائص')}>
          {!sel ? <p className="muted small">{tr('Select an element on the canvas.', 'اختر عنصراً من مساحة التصميم.')}</p> : (
            <div className="stack">
              {sel.type === 'text' && (
                <>
                  <textarea rows={3} value={sel.text} onChange={(e) => update(sel.id, { text: e.target.value })} />
                  <Field label={tr('Font', 'الخط')}>
                    <select value={sel.fontFamily} onChange={(e) => update(sel.id, { fontFamily: e.target.value })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select>
                  </Field>
                  <div className="grid-2">
                    <Field label={tr('Size', 'الحجم')}><input type="number" min={8} max={400} value={sel.fontSize} onChange={(e) => update(sel.id, { fontSize: Number(e.target.value) })} /></Field>
                    <Field label={tr('Weight', 'السماكة')}>
                      <select value={sel.fontWeight} onChange={(e) => update(sel.id, { fontWeight: e.target.value })}>{['400', '600', '700', '800'].map((w) => <option key={w}>{w}</option>)}</select>
                    </Field>
                  </div>
                  <div className="row gap-s">
                    <input type="color" value={sel.color} onChange={(e) => update(sel.id, { color: e.target.value })} />
                    <div className="seg">
                      {(['left', 'center', 'right'] as const).map((a) => <button key={a} className={sel.align === a ? 'active' : ''} onClick={() => update(sel.id, { align: a })}>{a[0].toUpperCase()}</button>)}
                    </div>
                  </div>
                </>
              )}
              {(sel.type === 'rect' || sel.type === 'circle') && <Field label={tr('Fill', 'التعبئة')}><input type="color" value={sel.fill} onChange={(e) => update(sel.id, { fill: e.target.value })} /></Field>}
              <div className="grid-2">
                <Field label="W"><input type="number" value={Math.round(sel.w)} onChange={(e) => update(sel.id, { w: Number(e.target.value) })} /></Field>
                <Field label="H"><input type="number" value={Math.round(sel.h)} onChange={(e) => update(sel.id, { h: Number(e.target.value) })} disabled={sel.type === 'text'} /></Field>
              </div>
              {sel.type !== 'text' && <Field label={tr('Radius', 'الاستدارة')}><input type="range" min={0} max={400} value={sel.radius} onChange={(e) => update(sel.id, { radius: Number(e.target.value) })} /></Field>}
              <Field label={tr('Opacity', 'الشفافية')}><input type="range" min={0.05} max={1} step={0.05} value={sel.opacity} onChange={(e) => update(sel.id, { opacity: Number(e.target.value) })} /></Field>
              <div className="row gap-s wrap">
                <Button size="sm" variant="secondary" icon={<ArrowUp size={14} />} onClick={() => setDesign((d) => ({ ...d, elements: [...d.elements.filter((e) => e.id !== sel.id), sel] }))}>{tr('Front', 'للأمام')}</Button>
                <Button size="sm" variant="secondary" icon={<ArrowDown size={14} />} onClick={() => setDesign((d) => ({ ...d, elements: [sel, ...d.elements.filter((e) => e.id !== sel.id)] }))}>{tr('Back', 'للخلف')}</Button>
                <Button size="sm" variant="danger" icon={<Trash2 size={14} />} onClick={() => { setDesign((d) => ({ ...d, elements: d.elements.filter((e) => e.id !== sel.id) })); setSelected(null); }}>{tr('Delete', 'حذف')}</Button>
              </div>
            </div>
          )}
        </Card>
        <Card title={tr('Layers', 'الطبقات')}>
          <div className="list">
            {[...design.elements].reverse().map((e) => (
              <div key={e.id} className={`list-item ${selected === e.id ? 'active' : ''}`} onClick={() => setSelected(e.id)}>
                {e.type === 'text' ? <Type size={13} /> : e.type === 'image' ? <ImageIcon size={13} /> : e.type === 'circle' ? <Circle size={13} /> : <Square size={13} />}
                <span className="ellipsis small">{e.type === 'text' ? e.text : e.type}</span>
              </div>
            ))}
          </div>
        </Card>
      </aside>
    </div>
  );
}

/* ------------------------------ AI image generator ------------------------------ */

function ImageGenerator() {
  const { tr } = useI18n();
  const [form, setForm] = useState({ prompt: '', size: '1024x1024', style: 'photo' });
  const [mode, setMode] = useState<'image' | 'product'>('image');
  const [productFile, setProductFile] = useState<UploadedFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [gallery, setGallery] = useState<UploadedFile[]>([]);
  useEffect(() => {
    api<{ files: UploadedFile[] }>('/files').then((r) => setGallery(r.files.filter((f) => f.kind === 'image' && /^(ai-image|product|edited|no-background)/.test(f.name)))).catch(() => {});
  }, []);
  const go = async () => {
    setBusy(true);
    try {
      const r = mode === 'image'
        ? await api<{ file: UploadedFile }>('/design/image', { body: form, ai: true })
        : await api<{ file: UploadedFile }>('/design/product', { body: { prompt: form.prompt, size: form.size, fileId: productFile?.id }, ai: true });
      setGallery((g) => [r.file, ...g]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid-side">
      <Card>
        <div className="stack">
          <div className="seg">
            <button className={mode === 'image' ? 'active' : ''} onClick={() => setMode('image')}>{tr('Image', 'صورة')}</button>
            <button className={mode === 'product' ? 'active' : ''} onClick={() => setMode('product')}>{tr('Product photo', 'صورة منتج')}</button>
          </div>
          <textarea rows={5} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} placeholder={mode === 'image' ? tr('A futuristic city at sunset, cinematic…', 'مدينة مستقبلية عند الغروب، سينمائية…') : tr('Luxury perfume bottle on marble with soft light…', 'زجاجة عطر فاخرة على رخام بإضاءة ناعمة…')} />
          {mode === 'product' && (
            <div className="row gap-s">
              <AttachButton accept="image/*" multiple={false} label={tr('Your product photo (optional)', 'صورة منتجك (اختياري)')} onUploaded={(f) => setProductFile(f[0])} />
              {productFile && <span className="small ellipsis">{productFile.name}</span>}
            </div>
          )}
          <div className="grid-2">
            <Field label={tr('Size', 'المقاس')}>
              <select value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })}>
                <option value="1024x1024">1:1 (1024×1024)</option>
                <option value="1536x1024">3:2 (1536×1024)</option>
                <option value="1024x1536">2:3 (1024×1536)</option>
              </select>
            </Field>
            {mode === 'image' && (
              <Field label={tr('Style', 'النمط')}>
                <select value={form.style} onChange={(e) => setForm({ ...form, style: e.target.value })}>
                  <option value="photo">{tr('Photorealistic', 'واقعي')}</option>
                  <option value="illustration">{tr('Illustration', 'رسم توضيحي')}</option>
                  <option value="3d">3D</option>
                  <option value="minimal">{tr('Minimal', 'بسيط')}</option>
                  <option value="ad">{tr('Advertising', 'إعلاني')}</option>
                  <option value="none">{tr('None', 'بدون')}</option>
                </select>
              </Field>
            )}
          </div>
          <Button icon={<Sparkles size={16} />} loading={busy} disabled={form.prompt.trim().length < 3} onClick={go}>{tr('Generate', 'إنشاء')}</Button>
        </div>
      </Card>
      <div>
        {gallery.length === 0 ? <Empty icon={<ImageIcon size={36} />} title={tr('Your AI images will appear here', 'ستظهر صورك هنا')} /> : (
          <div className="gallery">
            {gallery.map((g) => (
              <figure key={g.id}>
                <img src={g.url} alt={g.name} loading="lazy" />
                <figcaption><a className="btn btn-sm btn-secondary" href={fileUrl(g.id, true)}><Download size={14} />PNG</a></figcaption>
              </figure>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ Brand studio ------------------------------ */

interface Brand {
  brandName: string;
  tagline: string;
  logos: { name: string; concept: string; svg: string }[];
  palette: { name: string; hex: string; usage: string }[];
  typography: { heading: string; body: string };
  voice: string;
  guidelines: string[];
}

function BrandStudio() {
  const { tr, lang } = useI18n();
  const [form, setForm] = useState({ name: '', industry: '', description: '', style: 'modern, minimal, premium' });
  const [busy, setBusy] = useState(false);
  const [brand, setBrand] = useState<Brand | null>(null);
  const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const png = async (svg: string, name: string) => {
    const img = await loadImage(svgUrl(svg));
    const c = document.createElement('canvas');
    c.width = c.height = 1024;
    c.getContext('2d')!.drawImage(img, 0, 0, 1024, 1024);
    c.toBlob((b) => b && downloadBlob(b, `${name}.png`), 'image/png');
  };
  return (
    <div className="grid-side">
      <Card>
        <div className="stack">
          <Field label={tr('Brand name', 'اسم العلامة')}><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label={tr('Industry', 'المجال')}><input value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} /></Field>
          <Field label={tr('Description', 'الوصف')}><textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <Field label={tr('Style', 'الأسلوب')}><input value={form.style} onChange={(e) => setForm({ ...form, style: e.target.value })} /></Field>
          <Button icon={<Wand2 size={16} />} loading={busy} disabled={!form.name.trim()} onClick={async () => {
            setBusy(true);
            try {
              const r = await api<{ brand: Brand }>('/design/brand', { body: { ...form, lang }, ai: true });
              setBrand(r.brand);
            } finally {
              setBusy(false);
            }
          }}>{tr('Create brand identity', 'إنشاء الهوية البصرية')}</Button>
        </div>
      </Card>
      <div className="stack">
        {!brand ? <Empty icon={<Stamp size={36} />} title={tr('Logos, palette and typography will appear here', 'ستظهر الشعارات والألوان والخطوط هنا')} /> : (
          <>
            <Card title={`${brand.brandName} — ${brand.tagline}`}>
              <div className="logo-grid">
                {brand.logos.map((l, i) => (
                  <div key={i} className="logo-card">
                    <img src={svgUrl(l.svg)} alt={l.name} />
                    <strong>{l.name}</strong>
                    <p className="muted xsmall">{l.concept}</p>
                    <div className="row gap-s">
                      <Button size="sm" variant="secondary" onClick={() => downloadBlob(new Blob([l.svg], { type: 'image/svg+xml' }), `${brand.brandName}-logo-${i + 1}.svg`)}>SVG</Button>
                      <Button size="sm" variant="secondary" onClick={() => png(l.svg, `${brand.brandName}-logo-${i + 1}`)}>PNG</Button>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
            <Card title={tr('Colour palette', 'لوحة الألوان')}>
              <div className="swatches">
                {brand.palette.map((p) => (
                  <div key={p.hex + p.name} className="swatch">
                    <div style={{ background: p.hex }} />
                    <strong>{p.name}</strong>
                    <code>{p.hex}</code>
                    <span className="muted xsmall">{p.usage}</span>
                  </div>
                ))}
              </div>
            </Card>
            <Card title={tr('Typography & voice', 'الخطوط وأسلوب العلامة')}>
              <p><strong>{tr('Headings', 'العناوين')}:</strong> {brand.typography.heading} · <strong>{tr('Body', 'النصوص')}:</strong> {brand.typography.body}</p>
              <p className="muted">{brand.voice}</p>
              <ul>{brand.guidelines.map((g, i) => <li key={i}>{g}</li>)}</ul>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ Photo editor ------------------------------ */

const FILTERS = { brightness: 100, contrast: 100, saturate: 100, hue: 0, blur: 0, grayscale: 0, sepia: 0 };

function PhotoEditor() {
  const { tr } = useI18n();
  const toast = useToast();
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [f, setF] = useState(FILTERS);
  const [rotate, setRotate] = useState(0);
  const [flip, setFlip] = useState(false);
  const [bgColor, setBgColor] = useState('#ffffff');
  const [replaceBg, setReplaceBg] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const filterStr = useMemo(() => `brightness(${f.brightness}%) contrast(${f.contrast}%) saturate(${f.saturate}%) hue-rotate(${f.hue}deg) blur(${f.blur}px) grayscale(${f.grayscale}%) sepia(${f.sepia}%)`, [f]);

  const draw = useCallback(async (target: HTMLCanvasElement) => {
    if (!file) return;
    const img = await loadImage(file.url);
    const rot = (rotate % 360 + 360) % 360;
    const swap = rot === 90 || rot === 270;
    target.width = swap ? img.height : img.width;
    target.height = swap ? img.width : img.height;
    const ctx = target.getContext('2d')!;
    if (replaceBg) {
      ctx.fillStyle = bgColor;
      ctx.fillRect(0, 0, target.width, target.height);
    }
    ctx.save();
    ctx.translate(target.width / 2, target.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    if (flip) ctx.scale(-1, 1);
    ctx.filter = filterStr;
    ctx.drawImage(img, -img.width / 2, -img.height / 2);
    ctx.restore();
  }, [file, rotate, flip, filterStr, replaceBg, bgColor]);

  useEffect(() => {
    if (canvasRef.current) void draw(canvasRef.current);
  }, [draw]);

  /** Uploads the current edited canvas so server-side AI tools work on what the user sees. */
  const currentAsFile = async () => {
    const c = canvasRef.current!;
    const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
    const [up] = await uploadFiles([new File([blob], 'edited.png', { type: 'image/png' })]);
    return up;
  };

  const ai = async (kind: 'remove-bg' | 'edit') => {
    if (!file) return;
    setBusy(kind);
    try {
      const src = f === FILTERS && !rotate && !flip ? file : await currentAsFile();
      const r = kind === 'remove-bg'
        ? await api<{ file: UploadedFile }>('/design/remove-bg', { body: { fileId: src.id }, ai: true })
        : await api<{ file: UploadedFile }>('/design/edit', { body: { fileId: src.id, prompt: aiPrompt, size: '1024x1024' }, ai: true });
      setFile(r.file);
      setF(FILTERS);
      setRotate(0);
      setFlip(false);
      if (kind === 'remove-bg') setReplaceBg(false);
      toast('success', tr('Done', 'تم'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid-side">
      <Card>
        <div className="stack">
          <AttachButton accept="image/png,image/jpeg,image/webp" multiple={false} label={tr('Upload photo', 'رفع صورة')} onUploaded={(u) => { setFile(u[0]); setF(FILTERS); setRotate(0); }} />
          {file && (
            <>
              {(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((k) => (
                <Field key={k} label={`${k} (${f[k]})`}>
                  <input type="range" min={k === 'hue' ? -180 : 0} max={k === 'blur' ? 20 : k === 'hue' ? 180 : k === 'grayscale' || k === 'sepia' ? 100 : 200} value={f[k]} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} />
                </Field>
              ))}
              <div className="row gap-s wrap">
                <Button size="sm" variant="secondary" icon={<RotateCw size={14} />} onClick={() => setRotate((r) => r + 90)}>{tr('Rotate', 'تدوير')}</Button>
                <Button size="sm" variant="secondary" icon={<FlipHorizontal size={14} />} onClick={() => setFlip((x) => !x)}>{tr('Flip', 'قلب')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setF(FILTERS)}>{tr('Reset', 'إعادة ضبط')}</Button>
              </div>
              <hr />
              <Button variant="secondary" icon={<Eraser size={16} />} loading={busy === 'remove-bg'} onClick={() => ai('remove-bg')}>{tr('Remove background (AI)', 'إزالة الخلفية (ذكاء اصطناعي)')}</Button>
              <label className="row gap-s small"><input type="checkbox" checked={replaceBg} onChange={(e) => setReplaceBg(e.target.checked)} />{tr('Replace transparent background with colour', 'استبدال الخلفية الشفافة بلون')}<input type="color" value={bgColor} onChange={(e) => setBgColor(e.target.value)} /></label>
              <Field label={tr('AI edit / enhance', 'تعديل وتحسين بالذكاء الاصطناعي')}>
                <textarea rows={2} value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} placeholder={tr('e.g. enhance lighting and sharpness, place product on a beach', 'مثال: حسّن الإضاءة والحدة، ضع المنتج على شاطئ')} />
              </Field>
              <Button variant="secondary" icon={<Package size={16} />} loading={busy === 'edit'} disabled={aiPrompt.trim().length < 3} onClick={() => ai('edit')}>{tr('Apply AI edit', 'تطبيق التعديل')}</Button>
              <hr />
              <div className="row gap-s">
                <Button size="sm" icon={<Download size={14} />} onClick={() => canvasRef.current?.toBlob((b) => b && downloadBlob(b, 'idea-photo.png'), 'image/png')}>PNG</Button>
                <Button size="sm" variant="secondary" icon={<Download size={14} />} onClick={async () => {
                  const c = document.createElement('canvas');
                  await draw(c);
                  const out = document.createElement('canvas');
                  out.width = c.width; out.height = c.height;
                  const ctx = out.getContext('2d')!;
                  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(c, 0, 0);
                  out.toBlob((b) => b && downloadBlob(b, 'idea-photo.jpg'), 'image/jpeg', 0.92);
                }}>JPG</Button>
              </div>
            </>
          )}
        </div>
      </Card>
      <div className="photo-stage checker">
        {file ? <canvas ref={canvasRef} className="photo-canvas" /> : <Empty icon={<ImageIcon size={36} />} title={tr('Upload a photo to start editing', 'ارفع صورة لبدء التحرير')} />}
      </div>
    </div>
  );
}
