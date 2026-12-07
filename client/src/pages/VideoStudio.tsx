import { useEffect, useRef, useState } from 'react';
import { Video, Film, Music, Mic, Captions, Scissors, Trash2, ArrowUp, ArrowDown, Download, Wand2, Sparkles, Languages, Play, Eraser, ScrollText, Plus } from 'lucide-react';
import { api, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { fileUrl } from '../lib/download';
import { AttachButton } from '../components/Attachments';
import { Badge, Button, Card, Empty, Field, PageHeader, Tabs, formatBytes } from '../components/ui';

interface Caps { ffmpeg: boolean; transcription: boolean; tts: boolean; textToVideo: boolean; backgroundRemoval: boolean; voices: string[]; freeMaxResolution: number }
interface Clip { key: string; file: UploadedFile; start: number; end: number; duration: number }
interface Script { title: string; hook: string; scenes: { seconds: number; visual: string; voiceover: string; onScreenText: string }[]; caption: string; hashtags: string[]; musicMood: string; srt: string }

const PRESETS = [
  { id: 'tiktok', en: 'TikTok / Reels / Shorts', ar: 'تيك توك / ريلز / شورتس', aspect: '9:16' },
  { id: 'instagram', en: 'Instagram post (1:1)', ar: 'منشور إنستغرام (1:1)', aspect: '1:1' },
  { id: 'instagram45', en: 'Instagram portrait (4:5)', ar: 'إنستغرام عمودي (4:5)', aspect: '4:5' },
  { id: 'youtube', en: 'YouTube (16:9)', ar: 'يوتيوب (16:9)', aspect: '16:9' },
  { id: 'original', en: 'Original aspect', ar: 'المقاس الأصلي', aspect: 'original' },
];

export default function VideoStudio() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const [caps, setCaps] = useState<Caps | null>(null);
  const [library, setLibrary] = useState<UploadedFile[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [settings, setSettings] = useState({ aspect: '9:16', resolution: 720, fit: 'crop', transition: 'fade', transitionDuration: 0.6, effect: 'none', fadeInOut: true, muteOriginal: false, originalVolume: 1, title: 'IDEA AI video' });
  const [music, setMusic] = useState<{ file: UploadedFile; volume: number } | null>(null);
  const [voice, setVoice] = useState<{ file: UploadedFile; volume: number } | null>(null);
  const [srt, setSrt] = useState('');
  const [subStyle, setSubStyle] = useState({ burn: true, fontSize: 22, color: '#ffffff', position: 'bottom', font: 'Noto Sans Arabic' });
  const [panel, setPanel] = useState<'subtitles' | 'audio' | 'ai'>('subtitles');
  const [busy, setBusy] = useState<string | null>(null);
  const [job, setJob] = useState<{ id: string; status: string; progress: number; error?: string; result?: { file: UploadedFile; width: number; height: number } } | null>(null);
  const [tts, setTts] = useState({ text: '', voice: 'alloy' });
  const [scriptForm, setScriptForm] = useState({ topic: '', platform: 'tiktok', seconds: 30 });
  const [script, setScript] = useState<Script | null>(null);
  const [genPrompt, setGenPrompt] = useState('');
  const playerRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    api<Caps>('/video/capabilities').then(setCaps).catch(() => {});
    api<{ files: UploadedFile[] }>('/files').then((r) => setLibrary(r.files.filter((f) => f.kind === 'video' || f.kind === 'audio'))).catch(() => {});
  }, []);

  useEffect(() => {
    if (!job || job.status === 'done' || job.status === 'error') return;
    const t = setInterval(async () => {
      const r = await api<{ job: NonNullable<typeof job> }>(`/video/jobs/${job.id}`, { silent: true }).catch(() => null);
      if (!r) return;
      setJob(r.job);
      if (r.job.status === 'done') {
        toast('success', tr('Video exported!', 'تم تصدير الفيديو!'));
        setLibrary((l) => [r.job.result!.file, ...l]);
      }
      if (r.job.status === 'error') toast('error', r.job.error ?? 'Export failed');
    }, 1500);
    return () => clearInterval(t);
  }, [job, toast, tr]);

  const addClip = async (f: UploadedFile) => {
    if (f.kind !== 'video') return;
    try {
      const r = await api<{ probe: { duration: number } }>('/video/probe', { body: { fileId: f.id } });
      const c: Clip = { key: crypto.randomUUID(), file: f, start: 0, end: Number(r.probe.duration.toFixed(2)), duration: r.probe.duration };
      setClips((cs) => [...cs, c]);
      setCurrent(c.key);
    } catch {
      /* global */
    }
  };

  const cur = clips.find((c) => c.key === current) ?? null;
  const total = clips.reduce((a, c) => a + (c.end - c.start), 0) - (settings.transition !== 'none' && clips.length > 1 ? settings.transitionDuration * (clips.length - 1) : 0);
  const setClip = (key: string, patch: Partial<Clip>) => setClips((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const move = (i: number, d: number) => setClips((cs) => {
    const n = [...cs];
    const j = i + d;
    if (j < 0 || j >= n.length) return cs;
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  const exportVideo = async () => {
    const r = await api<{ jobId: string }>('/video/export', {
      body: {
        clips: clips.map((c) => ({ fileId: c.file.id, start: c.start, end: c.end })),
        ...settings,
        music: music ? { fileId: music.file.id, volume: music.volume } : undefined,
        voiceover: voice ? { fileId: voice.file.id, volume: voice.volume } : undefined,
        subtitles: srt.trim() && subStyle.burn ? { srt, fontSize: subStyle.fontSize, color: subStyle.color, position: subStyle.position, font: subStyle.font } : undefined,
      },
    });
    setJob({ id: r.jobId, status: 'queued', progress: 0 });
  };

  const transcribe = async () => {
    if (!cur) return;
    setBusy('transcribe');
    try {
      const r = await api<{ srt: string }>('/video/transcribe', { body: { fileId: cur.file.id, language: lang }, ai: true });
      setSrt(r.srt);
      toast('success', tr('Subtitles generated', 'تم إنشاء الترجمة'));
    } finally {
      setBusy(null);
    }
  };

  const disabled = caps && !caps.ffmpeg;

  return (
    <div className="page wide">
      <PageHeader icon={<Video />} title={tr('AI Video Studio', 'استوديو الفيديو بالذكاء الاصطناعي')} subtitle={tr('Trim, merge, resize for every platform, subtitles, voice-over, music and effects — exported as MP4.', 'قص ودمج وتغيير المقاس لكل منصة، ترجمة، تعليق صوتي، موسيقى وتأثيرات — بصيغة MP4.')} />
      {disabled && <div className="notice notice-warn">{tr('Video processing is unavailable: ffmpeg is not installed on the server.', 'معالجة الفيديو غير متاحة: ffmpeg غير مثبت على الخادم.')}</div>}
      <div className="video-layout">
        <aside className="stack">
          <Card title={tr('Media library', 'مكتبة الوسائط')} actions={<AttachButton accept="video/*,audio/*" onUploaded={(f) => { setLibrary((l) => [...f, ...l]); f.filter((x) => x.kind === 'video').forEach((x) => void addClip(x)); }} />}>
            {library.length === 0 ? <p className="muted small">{tr('Upload videos or audio (up to 500MB).', 'ارفع فيديو أو صوت (حتى 500 ميجابايت).')}</p> : (
              <div className="list">
                {library.map((f) => (
                  <div key={f.id} className="list-item">
                    {f.kind === 'video' ? <Film size={14} /> : <Music size={14} />}
                    <span className="grow ellipsis small" title={f.name}>{f.name}</span>
                    <span className="muted xsmall">{formatBytes(f.size)}</span>
                    {f.kind === 'video' && <button className="icon-btn" title={tr('Add to timeline', 'إضافة للخط الزمني')} onClick={() => addClip(f)}><Plus size={14} /></button>}
                    {f.kind === 'audio' && <button className="icon-btn" title={tr('Use as music', 'استخدام كموسيقى')} onClick={() => setMusic({ file: f, volume: 0.3 })}><Music size={14} /></button>}
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card title={tr('Format', 'المقاس')}>
            <div className="stack">
              {PRESETS.map((p) => (
                <label key={p.id} className={`radio-card ${settings.aspect === p.aspect ? 'active' : ''}`}>
                  <input type="radio" name="aspect" checked={settings.aspect === p.aspect} onChange={() => setSettings({ ...settings, aspect: p.aspect })} />
                  <span>{lang === 'ar' ? p.ar : p.en}</span>
                </label>
              ))}
              <div className="grid-2">
                <Field label={tr('Resolution', 'الدقة')}>
                  <select value={settings.resolution} onChange={(e) => setSettings({ ...settings, resolution: Number(e.target.value) })}>
                    {[480, 720, 1080, 1440, 2160].map((r) => <option key={r} value={r}>{r}p{r > (caps?.freeMaxResolution ?? 720) ? ' ★' : ''}</option>)}
                  </select>
                </Field>
                <Field label={tr('Fit', 'الملاءمة')}>
                  <select value={settings.fit} onChange={(e) => setSettings({ ...settings, fit: e.target.value })}>
                    <option value="crop">{tr('Crop (fill)', 'قص (ملء)')}</option>
                    <option value="pad">{tr('Letterbox', 'حواف سوداء')}</option>
                  </select>
                </Field>
              </div>
              <p className="muted xsmall">★ {tr('Premium', 'بريميوم')}</p>
            </div>
          </Card>
        </aside>

        <section className="stack">
          <Card>
            {cur ? (
              <div className="stack">
                <video ref={playerRef} className="player" src={cur.file.url} controls preload="metadata" key={cur.key} />
                <div className="row gap-s wrap">
                  <Scissors size={16} />
                  <Field label={tr('Start (s)', 'البداية (ث)')}><input type="number" step={0.1} min={0} max={cur.end - 0.1} value={cur.start} onChange={(e) => setClip(cur.key, { start: Math.max(0, Number(e.target.value)) })} /></Field>
                  <Field label={tr('End (s)', 'النهاية (ث)')}><input type="number" step={0.1} min={cur.start + 0.1} max={cur.duration} value={cur.end} onChange={(e) => setClip(cur.key, { end: Math.min(cur.duration, Number(e.target.value)) })} /></Field>
                  <Button size="sm" variant="secondary" onClick={() => playerRef.current && setClip(cur.key, { start: Number(playerRef.current.currentTime.toFixed(2)) })}>{tr('Set start = playhead', 'البداية = الموضع الحالي')}</Button>
                  <Button size="sm" variant="secondary" onClick={() => playerRef.current && setClip(cur.key, { end: Number(playerRef.current.currentTime.toFixed(2)) })}>{tr('Set end = playhead', 'النهاية = الموضع الحالي')}</Button>
                </div>
              </div>
            ) : <Empty icon={<Film size={36} />} title={tr('Add clips to the timeline', 'أضف مقاطع إلى الخط الزمني')} text={tr('Upload videos from the media library.', 'ارفع مقاطع من مكتبة الوسائط.')} />}
          </Card>
          <Card title={<span className="row gap-s">{tr('Timeline', 'الخط الزمني')} <Badge>{total.toFixed(1)}s</Badge></span>}>
            <div className="timeline">
              {clips.map((c, i) => (
                <div key={c.key} className={`clip ${current === c.key ? 'active' : ''}`} onClick={() => setCurrent(c.key)} style={{ flexGrow: Math.max(1, c.end - c.start) }}>
                  <span className="ellipsis small">{i + 1}. {c.file.name}</span>
                  <span className="xsmall mono">{c.start.toFixed(1)}–{c.end.toFixed(1)}s</span>
                  <span className="row">
                    <button className="icon-btn" onClick={(e) => { e.stopPropagation(); move(i, -1); }}><ArrowUp size={12} className="rot-rtl" /></button>
                    <button className="icon-btn" onClick={(e) => { e.stopPropagation(); move(i, 1); }}><ArrowDown size={12} className="rot-rtl" /></button>
                    <button className="icon-btn" onClick={(e) => { e.stopPropagation(); setClips((cs) => cs.filter((x) => x.key !== c.key)); }}><Trash2 size={12} /></button>
                  </span>
                </div>
              ))}
              {!clips.length && <span className="muted small">{tr('Empty timeline', 'الخط الزمني فارغ')}</span>}
            </div>
            <div className="grid-4 top-gap">
              <Field label={tr('Transition', 'الانتقال')}>
                <select value={settings.transition} onChange={(e) => setSettings({ ...settings, transition: e.target.value })}>
                  {['none', 'fade', 'fadeblack', 'dissolve', 'wipeleft', 'slideleft', 'circleopen'].map((t) => <option key={t}>{t}</option>)}
                </select>
              </Field>
              <Field label={tr('Effect', 'التأثير')}>
                <select value={settings.effect} onChange={(e) => setSettings({ ...settings, effect: e.target.value })}>
                  {['none', 'vivid', 'cinematic', 'grayscale', 'sepia', 'blur'].map((t) => <option key={t}>{t}</option>)}
                </select>
              </Field>
              <Field label={tr('Title', 'العنوان')}><input value={settings.title} onChange={(e) => setSettings({ ...settings, title: e.target.value })} /></Field>
              <label className="row gap-s small"><input type="checkbox" checked={settings.fadeInOut} onChange={(e) => setSettings({ ...settings, fadeInOut: e.target.checked })} />{tr('Fade in/out', 'ظهور/اختفاء تدريجي')}</label>
            </div>
            <div className="row gap-s top-gap">
              <Button icon={<Download size={16} />} disabled={!clips.length || Boolean(disabled) || (job !== null && !['done', 'error'].includes(job.status))} onClick={exportVideo}>{tr('Export MP4', 'تصدير MP4')}</Button>
              {job && job.status !== 'done' && job.status !== 'error' && (
                <div className="grow">
                  <div className="meter"><div className="meter-fill" style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>
                  <span className="xsmall muted">{tr('Rendering…', 'جارٍ التصدير…')} {Math.round(job.progress * 100)}%</span>
                </div>
              )}
            </div>
            {job?.status === 'done' && job.result && (
              <div className="export-result">
                <video src={job.result.file.url} controls className="player-sm" />
                <a className="btn btn-primary" href={fileUrl(job.result.file.id, true)}><Download size={16} />{tr('Download', 'تنزيل')} ({job.result.width}×{job.result.height})</a>
              </div>
            )}
            {job?.status === 'error' && <div className="notice notice-error small" dir="ltr">{job.error}</div>}
          </Card>
        </section>

        <aside className="stack">
          <Tabs value={panel} onChange={setPanel} tabs={[
            { id: 'subtitles', label: tr('Subtitles', 'الترجمة'), icon: <Captions size={14} /> },
            { id: 'audio', label: tr('Audio', 'الصوت'), icon: <Music size={14} /> },
            { id: 'ai', label: 'AI', icon: <Sparkles size={14} /> },
          ]} />
          {panel === 'subtitles' && (
            <Card>
              <div className="stack">
                <Button variant="secondary" icon={<Wand2 size={16} />} loading={busy === 'transcribe'} disabled={!cur} onClick={transcribe}>{tr('Auto-subtitle selected clip', 'ترجمة تلقائية للمقطع المحدد')}</Button>
                <p className="muted xsmall">{tr('Transcribes the full source clip. Adjust timings if you trimmed it.', 'يتم تفريغ المقطع الأصلي كاملاً. عدّل التوقيت إذا قمت بقصه.')}</p>
                <textarea dir="auto" rows={10} className="mono small" value={srt} onChange={(e) => setSrt(e.target.value)} placeholder={'1\n00:00:00,000 --> 00:00:02,500\n...'} />
                <div className="row gap-s">
                  <Button size="sm" variant="secondary" icon={<Languages size={14} />} disabled={!srt.trim()} loading={busy === 'tr-ar'} onClick={async () => { setBusy('tr-ar'); try { setSrt((await api<{ srt: string }>('/video/translate-subtitles', { body: { srt, target: 'ar' }, ai: true })).srt); } finally { setBusy(null); } }}>→ العربية</Button>
                  <Button size="sm" variant="secondary" icon={<Languages size={14} />} disabled={!srt.trim()} loading={busy === 'tr-en'} onClick={async () => { setBusy('tr-en'); try { setSrt((await api<{ srt: string }>('/video/translate-subtitles', { body: { srt, target: 'en' }, ai: true })).srt); } finally { setBusy(null); } }}>→ English</Button>
                  <Button size="sm" variant="ghost" disabled={!srt.trim()} onClick={() => { const b = new Blob([srt], { type: 'application/x-subrip' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'subtitles.srt'; a.click(); }}>.srt</Button>
                </div>
                <label className="row gap-s small"><input type="checkbox" checked={subStyle.burn} onChange={(e) => setSubStyle({ ...subStyle, burn: e.target.checked })} />{tr('Burn subtitles into video', 'دمج الترجمة في الفيديو')}</label>
                <div className="grid-2">
                  <Field label={tr('Size', 'الحجم')}><input type="number" min={10} max={80} value={subStyle.fontSize} onChange={(e) => setSubStyle({ ...subStyle, fontSize: Number(e.target.value) })} /></Field>
                  <Field label={tr('Colour', 'اللون')}><input type="color" value={subStyle.color} onChange={(e) => setSubStyle({ ...subStyle, color: e.target.value })} /></Field>
                </div>
                <Field label={tr('Position', 'الموضع')}>
                  <select value={subStyle.position} onChange={(e) => setSubStyle({ ...subStyle, position: e.target.value })}>
                    <option value="bottom">{tr('Bottom', 'أسفل')}</option><option value="middle">{tr('Middle', 'وسط')}</option><option value="top">{tr('Top', 'أعلى')}</option>
                  </select>
                </Field>
              </div>
            </Card>
          )}
          {panel === 'audio' && (
            <Card>
              <div className="stack">
                <label className="row gap-s small"><input type="checkbox" checked={settings.muteOriginal} onChange={(e) => setSettings({ ...settings, muteOriginal: e.target.checked })} />{tr('Mute original audio', 'كتم الصوت الأصلي')}</label>
                {!settings.muteOriginal && <Field label={tr('Original volume', 'مستوى الصوت الأصلي')}><input type="range" min={0} max={2} step={0.05} value={settings.originalVolume} onChange={(e) => setSettings({ ...settings, originalVolume: Number(e.target.value) })} /></Field>}
                <hr />
                <strong className="small">{tr('Background music', 'موسيقى خلفية')}</strong>
                {music ? (
                  <>
                    <div className="row gap-s small"><Music size={14} /><span className="ellipsis grow">{music.file.name}</span><button className="icon-btn" onClick={() => setMusic(null)}><Trash2 size={13} /></button></div>
                    <input type="range" min={0} max={1.5} step={0.05} value={music.volume} onChange={(e) => setMusic({ ...music, volume: Number(e.target.value) })} />
                  </>
                ) : <AttachButton accept="audio/*" multiple={false} label={tr('Upload music', 'رفع موسيقى')} onUploaded={(f) => setMusic({ file: f[0], volume: 0.3 })} />}
                <hr />
                <strong className="small">{tr('Voice-over', 'التعليق الصوتي')}</strong>
                {voice ? (
                  <>
                    <div className="row gap-s small"><Mic size={14} /><span className="ellipsis grow">{voice.file.name}</span><button className="icon-btn" onClick={() => setVoice(null)}><Trash2 size={13} /></button></div>
                    <audio src={voice.file.url} controls className="full" />
                    <input type="range" min={0} max={2} step={0.05} value={voice.volume} onChange={(e) => setVoice({ ...voice, volume: Number(e.target.value) })} />
                  </>
                ) : <AttachButton accept="audio/*" multiple={false} label={tr('Upload voice-over', 'رفع تعليق صوتي')} onUploaded={(f) => setVoice({ file: f[0], volume: 1 })} />}
                <Field label={tr('AI voice-over (text to speech)', 'تعليق صوتي بالذكاء الاصطناعي')}>
                  <textarea rows={3} value={tts.text} onChange={(e) => setTts({ ...tts, text: e.target.value })} dir="auto" />
                </Field>
                <div className="row gap-s">
                  <select value={tts.voice} onChange={(e) => setTts({ ...tts, voice: e.target.value })}>{(caps?.voices ?? ['alloy']).map((v) => <option key={v}>{v}</option>)}</select>
                  <Button size="sm" icon={<Mic size={14} />} loading={busy === 'tts'} disabled={!tts.text.trim()} onClick={async () => {
                    setBusy('tts');
                    try {
                      const r = await api<{ file: UploadedFile }>('/video/tts', { body: tts, ai: true });
                      setVoice({ file: r.file, volume: 1 });
                      setLibrary((l) => [r.file, ...l]);
                    } finally { setBusy(null); }
                  }}>{tr('Generate voice', 'توليد الصوت')}</Button>
                </div>
              </div>
            </Card>
          )}
          {panel === 'ai' && (
            <Card>
              <div className="stack">
                <strong className="small row gap-s"><ScrollText size={14} />{tr('Short video script', 'سيناريو فيديو قصير')}</strong>
                <textarea rows={2} value={scriptForm.topic} onChange={(e) => setScriptForm({ ...scriptForm, topic: e.target.value })} placeholder={tr('Topic, product or message…', 'الموضوع أو المنتج أو الرسالة…')} />
                <div className="grid-2">
                  <select value={scriptForm.platform} onChange={(e) => setScriptForm({ ...scriptForm, platform: e.target.value })}>
                    <option value="tiktok">TikTok</option><option value="instagram">Instagram</option><option value="youtube-shorts">YouTube Shorts</option><option value="youtube">YouTube</option>
                  </select>
                  <input type="number" min={10} max={600} value={scriptForm.seconds} onChange={(e) => setScriptForm({ ...scriptForm, seconds: Number(e.target.value) })} />
                </div>
                <Button size="sm" icon={<Sparkles size={14} />} loading={busy === 'script'} disabled={scriptForm.topic.trim().length < 3} onClick={async () => {
                  setBusy('script');
                  try { setScript((await api<{ script: Script }>('/video/script', { body: { ...scriptForm, lang }, ai: true })).script); } finally { setBusy(null); }
                }}>{tr('Write script', 'كتابة السيناريو')}</Button>
                {script && (
                  <div className="script small">
                    <strong>{script.title}</strong>
                    <p><em>{script.hook}</em></p>
                    <ol>{script.scenes.map((s, i) => <li key={i}><b>{s.seconds}s</b> — {s.visual}<br /><span className="muted">🎙 {s.voiceover}</span>{s.onScreenText && <><br />🅃 {s.onScreenText}</>}</li>)}</ol>
                    <p>{script.caption}</p>
                    <p className="muted">{script.hashtags.join(' ')}</p>
                    <div className="row gap-s wrap">
                      <Button size="sm" variant="secondary" onClick={() => setSrt(script.srt)}>{tr('Use as subtitles', 'استخدام كترجمة')}</Button>
                      <Button size="sm" variant="secondary" onClick={() => { setTts({ ...tts, text: script.scenes.map((s) => s.voiceover).join(' ') }); setPanel('audio'); }}>{tr('Send to voice-over', 'إرسال للتعليق الصوتي')}</Button>
                    </div>
                  </div>
                )}
                <hr />
                <strong className="small row gap-s"><Play size={14} />{tr('Text to video', 'تحويل النص إلى فيديو')}</strong>
                {!caps?.textToVideo && <p className="muted xsmall">{tr('Requires a video generation provider (REPLICATE_API_TOKEN + REPLICATE_VIDEO_MODEL).', 'يتطلب مزود توليد فيديو (REPLICATE_API_TOKEN و REPLICATE_VIDEO_MODEL).')}</p>}
                <textarea rows={2} value={genPrompt} onChange={(e) => setGenPrompt(e.target.value)} placeholder={tr('Describe the video…', 'صف الفيديو…')} />
                <Button size="sm" variant="secondary" loading={busy === 'gen'} disabled={genPrompt.trim().length < 5} onClick={async () => {
                  setBusy('gen');
                  try {
                    const r = await api<{ file: UploadedFile }>('/video/generate', { body: { prompt: genPrompt, aspect: settings.aspect === '9:16' ? '9:16' : settings.aspect === '1:1' ? '1:1' : '16:9' }, ai: true });
                    setLibrary((l) => [r.file, ...l]);
                    void addClip(r.file);
                  } finally { setBusy(null); }
                }}>{tr('Generate video', 'توليد الفيديو')}</Button>
                <hr />
                <strong className="small row gap-s"><Eraser size={14} />{tr('Remove video background', 'إزالة خلفية الفيديو')}</strong>
                {!caps?.backgroundRemoval && <p className="muted xsmall">{tr('Requires REPLICATE_API_TOKEN + REPLICATE_VIDEO_BG_MODEL.', 'يتطلب REPLICATE_API_TOKEN و REPLICATE_VIDEO_BG_MODEL.')}</p>}
                <Button size="sm" variant="secondary" loading={busy === 'vbg'} disabled={!cur} onClick={async () => {
                  if (!cur) return;
                  setBusy('vbg');
                  try {
                    const r = await api<{ file: UploadedFile }>('/video/remove-bg', { body: { fileId: cur.file.id }, ai: true });
                    setLibrary((l) => [r.file, ...l]);
                  } finally { setBusy(null); }
                }}>{tr('Process selected clip', 'معالجة المقطع المحدد')}</Button>
              </div>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}
