import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { oneDark } from '@codemirror/theme-one-dark';
async function loadLanguageExtension(language: string): Promise<Extension> {
  switch (language) {
    case 'javascript':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true });
    case 'typescript':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true });
    case 'python':
      return (await import('@codemirror/lang-python')).python();
    case 'json':
      return (await import('@codemirror/lang-json')).json();
    case 'yaml':
      return (await import('@codemirror/lang-yaml')).yaml();
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'html':
      return (await import('@codemirror/lang-html')).html();
    case 'css':
      return (await import('@codemirror/lang-css')).css();
    case 'xml':
      return (await import('@codemirror/lang-xml')).xml();
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql();
    case 'java':
      return (await import('@codemirror/lang-java')).java();
    case 'cpp':
      return (await import('@codemirror/lang-cpp')).cpp();
    case 'rust':
      return (await import('@codemirror/lang-rust')).rust();
    case 'go':
      return (await import('@codemirror/lang-go')).go();
    default:
      return [];
  }
}

const languageCompartment = new Compartment();

const colabTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#101318',
      color: '#dbe5f0',
      fontSize: '12.5px',
    },
    '.cm-scroller': {
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, ui-monospace, monospace',
      lineHeight: '1.6',
      overflow: 'auto',
    },
    '.cm-content': {
      padding: '10px 0',
      cursor: 'text',
    },
    '.cm-gutters': {
      backgroundColor: '#101318',
      color: '#4b5668',
      border: 'none',
      cursor: 'default',
    },
    '.cm-activeLine': {
      backgroundColor: '#161b23',
    },
    '.cm-activeLineGutter': {
      backgroundColor: '#161b23',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#f59e0b',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: '#f59e0b44',
    },
    '.cm-panels': {
      backgroundColor: '#151920',
      color: '#e6edf3',
    },
    '.cm-tooltip': {
      backgroundColor: '#1e242e',
      border: 'none',
    },
  },
  { dark: true },
);

interface CodeMirrorTextEditorProps {
  value: string;
  language: string;
  path: string;
  onChange: (value: string) => void;
  onSave: () => void;
}

export default function CodeMirrorTextEditor({
  value,
  language,
  path,
  onChange,
  onSave,
}: CodeMirrorTextEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: valueRef.current,
        extensions: [
          basicSetup,
          oneDark,
          colabTheme,
          EditorView.lineWrapping,
          EditorState.tabSize.of(2),
          languageCompartment.of([]),
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                onSaveRef.current();
                return true;
              },
            },
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    });
    let cancelled = false;
    void loadLanguageExtension(language).then((ext) => {
      if (!cancelled) {
        view.dispatch({ effects: languageCompartment.reconfigure(ext) });
      }
    });
    view.focus();
    return () => {
      cancelled = true;
      view.destroy();
    };
  }, [language, path]);

  return <div ref={hostRef} className="h-full w-full overflow-hidden" />;
}
