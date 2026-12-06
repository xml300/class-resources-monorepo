import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import {
  StreamLanguage,
  bracketMatching,
  defaultHighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import type { CodeLanguage } from "@repo/shared";

export type EditorLanguage = CodeLanguage;

export interface CodeMirrorEditorHandle {
  getCursorOffset: () => number;
  getValue: () => string;
  insertAt: (pos: number, text: string) => number;
  replaceAll: (text: string) => number;
  focus: () => void;
}

interface CodeMirrorEditorProps {
  value: string;
  onChange?: (nextValue: string) => void;
  language?: EditorLanguage;
  readOnly?: boolean;
  wrapLines?: boolean;
  showLineNumbers?: boolean;
  autoHeight?: boolean;
  onRun?: () => void;
  className?: string;
}

const languageCache = new Map<EditorLanguage, Extension[]>();

async function loadLanguageExtension(
  language: EditorLanguage
): Promise<Extension[]> {
  const cached = languageCache.get(language);
  if (cached) return cached;

  let ext: Extension[];
  switch (language) {
    case "javascript": {
      const { javascript } = await import("@codemirror/lang-javascript");
      ext = [javascript()];
      break;
    }
    case "typescript": {
      const { javascript } = await import("@codemirror/lang-javascript");
      ext = [javascript({ typescript: true })];
      break;
    }
    case "jsx": {
      const { javascript } = await import("@codemirror/lang-javascript");
      ext = [javascript({ jsx: true })];
      break;
    }
    case "tsx": {
      const { javascript } = await import("@codemirror/lang-javascript");
      ext = [javascript({ typescript: true, jsx: true })];
      break;
    }
    case "json": {
      const { json } = await import("@codemirror/lang-json");
      ext = [json()];
      break;
    }
    case "html": {
      const { html } = await import("@codemirror/lang-html");
      ext = [html()];
      break;
    }
    case "css": {
      const { css } = await import("@codemirror/lang-css");
      ext = [css()];
      break;
    }
    case "sql": {
      const { sql } = await import("@codemirror/lang-sql");
      ext = [sql()];
      break;
    }
    case "python": {
      const { python } = await import("@codemirror/lang-python");
      ext = [python()];
      break;
    }
    case "markdown": {
      const { markdown } = await import("@codemirror/lang-markdown");
      ext = [markdown()];
      break;
    }
    case "yaml": {
      const { yaml } = await import("@codemirror/lang-yaml");
      ext = [yaml()];
      break;
    }
    case "bash": {
      const { shell } = await import("@codemirror/legacy-modes/mode/shell");
      ext = [StreamLanguage.define(shell)];
      break;
    }
    case "dockerfile": {
      const { dockerFile } = await import(
        "@codemirror/legacy-modes/mode/dockerfile"
      );
      ext = [StreamLanguage.define(dockerFile)];
      break;
    }
    case "diff": {
      const { diff } = await import("@codemirror/legacy-modes/mode/diff");
      ext = [StreamLanguage.define(diff)];
      break;
    }
    case "plaintext":
    default:
      ext = [];
      break;
  }

  languageCache.set(language, ext);
  return ext;
}

const vscodeDarkTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#111216",
      color: "#d4d4d8",
      fontSize: "13px",
      height: "100%",
      maxWidth: "100%",
    },
    ".cm-scroller": {
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
      lineHeight: "1.6",
      overflowX: "auto",
      maxWidth: "100%",
    },
    ".cm-content": {
      padding: "10px 0",
    },
    ".cm-line": {
      padding: "0 14px",
    },
    ".cm-gutters": {
      backgroundColor: "#111216",
      color: "#52525b",
      borderRight: "1px solid #22232a",
      paddingRight: "4px",
      userSelect: "none",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 8px 0 12px",
      minWidth: "2.25rem",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "#181920",
      color: "#a1a1aa",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(39, 39, 46, 0.4)",
    },
    "&.cm-focused .cm-cursor": {
      borderLeftColor: "#34d399",
    },
    "&.cm-focused .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(16, 185, 129, 0.24)",
    },
    ".cm-selectionBackground": {
      backgroundColor: "rgba(16, 185, 129, 0.16)",
    },
    "&.cm-focused": {
      outline: "none",
    },
  },
  { dark: true }
);

const autoHeightTheme = EditorView.theme({
  "&": {
    height: "auto",
  },
  ".cm-scroller": {
    overflow: "auto",
  },
});

const readOnlyTheme = EditorView.theme({
  ".cm-cursor, .cm-dropCursor": {
    display: "none !important",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "#52525b",
  },
});

export const CodeMirrorEditor = forwardRef<
  CodeMirrorEditorHandle,
  CodeMirrorEditorProps
>(function CodeMirrorEditor(
  {
    value,
    onChange,
    language = "javascript",
    readOnly = false,
    wrapLines = false,
    showLineNumbers = true,
    autoHeight = false,
    onRun,
    className = "",
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);

  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  useImperativeHandle(
    ref,
    () => ({
      getCursorOffset() {
        const view = viewRef.current;
        if (!view) return value.length;
        return view.state.selection.main.head;
      },
      getValue() {
        const view = viewRef.current;
        return view ? view.state.doc.toString() : value;
      },
      insertAt(pos: number, text: string) {
        const view = viewRef.current;
        if (!view) return pos;
        const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
        const nextPos = clamped + text.length;
        view.dispatch({
          changes: { from: clamped, to: clamped, insert: text },
          selection: { anchor: nextPos },
          scrollIntoView: true,
        });
        return nextPos;
      },
      replaceAll(text: string) {
        const view = viewRef.current;
        if (!view) return text.length;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          selection: { anchor: text.length },
          scrollIntoView: true,
        });
        return text.length;
      },
      focus() {
        viewRef.current?.focus();
      },
    }),
    [value]
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialLangExt = languageCache.get(language) ?? [];
    const langCompartment = langCompartmentRef.current;

    const extensions: Extension[] = readOnly
      ? [
          ...(showLineNumbers ? [lineNumbers()] : []),
          highlightSpecialChars(),
          drawSelection(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          bracketMatching(),
          langCompartment.of(initialLangExt),
          oneDark,
          vscodeDarkTheme,
          readOnlyTheme,
          ...(autoHeight ? [autoHeightTheme] : []),
          ...(wrapLines ? [EditorView.lineWrapping] : []),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
        ]
      : [
          basicSetup,
          langCompartment.of(initialLangExt),
          oneDark,
          vscodeDarkTheme,
          ...(autoHeight ? [autoHeightTheme] : []),
          ...(wrapLines ? [EditorView.lineWrapping] : []),
          keymap.of([
            {
              key: "Mod-Enter",
              run: () => {
                onRunRef.current?.();
                return true;
              },
            },
            indentWithTab,
          ]),
          EditorState.readOnly.of(false),
          EditorView.editable.of(true),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChangeRef.current?.(update.state.doc.toString());
            }
          }),
        ];

    const state = EditorState.create({
      doc: value,
      extensions,
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Recreate editor only when structural mode changes (language reconfigures dynamically via Compartment)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, wrapLines, showLineNumbers, autoHeight]);

  // Dynamically load and reconfigure language grammar without recreating EditorView
  useEffect(() => {
    let active = true;
    void loadLanguageExtension(language).then((ext) => {
      if (!active || !viewRef.current) return;
      viewRef.current.dispatch({
        effects: langCompartmentRef.current.reconfigure(ext),
      });
    });
    return () => {
      active = false;
    };
  }, [language, readOnly, wrapLines, showLineNumbers, autoHeight]);

  // Sync external value updates (e.g., switching challenges, tabs, or clicking Reset)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== value) {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
      });
    }
  }, [value]);

  return (
    <div
      ref={containerRef}
      className={`min-w-0 w-full max-w-full overflow-hidden bg-[#111216] ${className}`}
    />
  );
});
