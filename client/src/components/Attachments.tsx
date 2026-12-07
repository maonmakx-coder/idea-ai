import { useRef, useState } from 'react';
import { Paperclip, X, FileText, Image as ImageIcon, Film, FileCode } from 'lucide-react';
import { uploadFiles, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { Spinner } from './ui';

export const ACCEPT_ALL = 'image/*,video/*,audio/*,.pdf,.doc,.docx,.xlsx,.xls,.csv,.pptx,.txt,.md,.json,.html,.css,.js,.jsx,.ts,.tsx,.py,.cs,.sql,.xml,.yml,.yaml';

export function kindIcon(kind: string, size = 14) {
  return kind === 'image' ? <ImageIcon size={size} /> : kind === 'video' ? <Film size={size} /> : kind === 'code' ? <FileCode size={size} /> : <FileText size={size} />;
}

export function AttachButton({ onUploaded, accept = ACCEPT_ALL, multiple = true, label }: { onUploaded: (f: UploadedFile[]) => void; accept?: string; multiple?: boolean; label?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { tr } = useI18n();
  const toast = useToast();
  return (
    <>
      <button type="button" className={label ? 'btn btn-secondary' : 'icon-btn'} onClick={() => ref.current?.click()} disabled={busy} title={tr('Upload files', 'رفع ملفات')}>
        {busy ? <Spinner size={16} /> : <Paperclip size={16} />}
        {label && <span>{label}</span>}
      </button>
      <input
        ref={ref}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        onChange={async (e) => {
          const files = e.target.files;
          if (!files?.length) return;
          setBusy(true);
          try {
            const up = await uploadFiles(files);
            onUploaded(up);
            toast('success', tr('Uploaded', 'تم الرفع'));
          } catch {
            /* toast by global handler */
          } finally {
            setBusy(false);
            e.target.value = '';
          }
        }}
      />
    </>
  );
}

export function AttachmentChips({ files, onRemove }: { files: UploadedFile[]; onRemove?: (id: string) => void }) {
  if (!files.length) return null;
  return (
    <div className="chips">
      {files.map((f) => (
        <span key={f.id} className="chip">
          {kindIcon(f.kind)}
          <span className="ellipsis">{f.name}</span>
          {onRemove && (
            <button className="icon-btn" onClick={() => onRemove(f.id)} aria-label="remove">
              <X size={12} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}
