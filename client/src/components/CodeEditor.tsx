import CodeMirror from '@uiw/react-codemirror';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { sql } from '@codemirror/lang-sql';
import { StreamLanguage } from '@codemirror/language';
import { csharp } from '@codemirror/legacy-modes/mode/clike';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { xml } from '@codemirror/legacy-modes/mode/xml';
import { useTheme } from '../lib/theme';

export function languageFor(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'html':
    case 'htm':
      return html();
    case 'css':
      return css();
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'json':
      return javascript();
    case 'jsx':
      return javascript({ jsx: true });
    case 'ts':
      return javascript({ typescript: true });
    case 'tsx':
      return javascript({ jsx: true, typescript: true });
    case 'py':
      return python();
    case 'sql':
      return sql();
    case 'cs':
      return StreamLanguage.define(csharp);
    case 'yml':
    case 'yaml':
      return StreamLanguage.define(yaml);
    case 'xml':
    case 'xaml':
    case 'csproj':
    case 'svg':
      return StreamLanguage.define(xml);
    default:
      return null;
  }
}

export function CodeEditor({ value, onChange, path, readOnly, height = '100%' }: { value: string; onChange?: (v: string) => void; path: string; readOnly?: boolean; height?: string }) {
  const { theme } = useTheme();
  const lang = languageFor(path);
  return (
    <div className="code-editor" dir="ltr">
      <CodeMirror
        value={value}
        height={height}
        theme={theme === 'dark' ? 'dark' : 'light'}
        extensions={lang ? [lang] : []}
        onChange={onChange}
        readOnly={readOnly}
        basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true, autocompletion: true, bracketMatching: true }}
      />
    </div>
  );
}

export default CodeEditor;
