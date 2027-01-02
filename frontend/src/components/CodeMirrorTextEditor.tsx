import { useEffect, useRef, useState } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { findNext, findPrevious, SearchQuery, setSearchQuery } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useT } from '../i18n';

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
    '.cm-searchMatch': {
      backgroundColor: '#f59e0b33',
      outline: '1px solid #f59e0b66',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: '#f59e0b66',
    },
  },
  { dark: true },
);

function countMatches(view: EditorView, query: SearchQuery): number {
  if (!query.search || !query.valid) return 0;
  let count = 0;
  try {
    const cursor = query.getCursor(view.state);
    for (let next = cursor.next(); !next.done; next = cursor.next()) count += 1;
  } catch {
    return 0;
  }
  return count;
}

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
  const t = useT();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setQueryText] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegexp, setUseRegexp] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [viewVersion, setViewVersion] = useState(0);

  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const openSearchRef = useRef<() => void>(() => {});
  const closeSearchRef = useRef<() => void>(() => {});

  openSearchRef.current = () => {
    const view = viewRef.current;
    if (view) {
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      if (selected && !selected.includes('\n')) setQueryText(selected);
    }
    setSearchOpen(true);
  };

  closeSearchRef.current = () => {
    setSearchOpen(false);
    viewRef.current?.focus();
  };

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
          Prec.high(
            keymap.of([
              {
                key: 'Mod-f',
                preventDefault: true,
                run: () => {
                  openSearchRef.current();
                  return true;
                },
              },
              {
                key: 'Escape',
                run: () => {
                  if (!searchOpenRef.current) return false;
                  closeSearchRef.current();
                  return true;
                },
              },
            ]),
          ),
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
    viewRef.current = view;
    setViewVersion((prev) => prev + 1);
    let cancelled = false;
    void loadLanguageExtension(language).then((ext) => {
      if (!cancelled) {
        view.dispatch({ effects: languageCompartment.reconfigure(ext) });
      }
    });
    view.focus();
    return () => {
      cancelled = true;
      if (viewRef.current === view) viewRef.current = null;
      view.destroy();
    };
  }, [language, path]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const activeQuery = searchOpen ? searchQuery : '';
    const query = new SearchQuery({
      search: activeQuery,
      caseSensitive,
      regexp: useRegexp,
    });
    view.dispatch({ effects: setSearchQuery.of(query) });
    setMatchCount(activeQuery ? countMatches(view, query) : 0);
  }, [searchQuery, caseSensitive, useRegexp, searchOpen, viewVersion]);

  useEffect(() => {
    if (!searchOpen) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [searchOpen]);

  const queryValid = new SearchQuery({
    search: searchQuery,
    caseSensitive,
    regexp: useRegexp,
  }).valid;

  const step = (direction: 'next' | 'previous') => {
    const view = viewRef.current;
    if (!view || !searchQuery) return;
    if (direction === 'next') findNext(view);
    else findPrevious(view);
    const query = new SearchQuery({ search: searchQuery, caseSensitive, regexp: useRegexp });
    setMatchCount(countMatches(view, query));
  };

  const toggleClass = (active: boolean) =>
    `flex h-6 min-w-6 items-center justify-center rounded px-1 font-mono text-[11px] transition-colors ${
      active
        ? 'bg-amber-soft text-amber-accent'
        : 'text-text-muted hover:bg-hover hover:text-text-primary'
    }`;

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={hostRef} className="h-full w-full overflow-hidden" />
      {searchOpen && (
        <div
          className="absolute right-3 top-2 z-10 flex items-center gap-0.5 rounded-lg border border-[#323c4c] bg-[#1b212b] px-1.5 py-1 text-[11px] text-text-secondary shadow-xl"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              closeSearchRef.current();
            } else if (event.key === 'Enter') {
              event.preventDefault();
              step(event.shiftKey ? 'previous' : 'next');
            }
          }}
        >
          <input
            ref={inputRef}
            type="text"
            value={searchQuery}
            onChange={(event) => setQueryText(event.target.value)}
            placeholder={t('common.editor.find')}
            aria-label={t('common.editor.find')}
            className={`h-6 w-40 bg-transparent px-1 font-mono text-xs text-text-primary placeholder:text-text-muted focus:outline-none ${
              searchQuery && !queryValid ? 'text-danger' : ''
            }`}
          />
          {searchQuery && (
            <span
              className="min-w-10 px-1 text-center font-mono tabular-nums text-text-muted"
              aria-live="polite"
            >
              {queryValid ? t('common.editor.matchCount', { count: matchCount }) : t('common.editor.invalidRegex')}
            </span>
          )}
          <button
            type="button"
            title={t('common.editor.matchCase')}
            aria-label={t('common.editor.matchCase')}
            aria-pressed={caseSensitive}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setCaseSensitive((prev) => !prev)}
            className={toggleClass(caseSensitive)}
          >
            Aa
          </button>
          <button
            type="button"
            title={t('common.editor.useRegex')}
            aria-label={t('common.editor.useRegex')}
            aria-pressed={useRegexp}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setUseRegexp((prev) => !prev)}
            className={toggleClass(useRegexp)}
          >
            .*
          </button>
          <button
            type="button"
            title={t('common.editor.previousMatch')}
            aria-label={t('common.editor.previousMatch')}
            disabled={!searchQuery || !queryValid}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => step('previous')}
            className="flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t('common.editor.nextMatch')}
            aria-label={t('common.editor.nextMatch')}
            disabled={!searchQuery || !queryValid}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => step('next')}
            className="flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t('common.editor.closeSearch')}
            aria-label={t('common.editor.closeSearch')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => closeSearchRef.current()}
            className="flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
