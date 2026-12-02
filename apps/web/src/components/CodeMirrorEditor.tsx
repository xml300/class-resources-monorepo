import { useEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { EditorState, type Extension } from "@codemirror/state";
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
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { sql } from "@codemirror/lang-sql";
import { python } from "@codemirror/lang-python";
import { markdown } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { oneDark } from "@codemirror/theme-one-dark";
import type { CodeLanguage } from "@repo/shared";

export type EditorLanguage = CodeLanguage;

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

function getLanguageExtension(language: EditorLanguage): Extension[] {
  switch (language) {
    case "javascript":
      return [javascript()];
    case "typescript":
      return [javascript({ typescript: true })];
    case "jsx":
      return [javascript({ jsx: true })];
    case "tsx":
      return [javascript({ typescript: true, jsx: true })];
    case "json":
      return [json()];
    case "html":
      return [html()];
    case "css":
      return [css()];
    case "sql":
      return [sql()];
    case "python":
      return [python()];
    case "markdown":
      return [markdown()];
    case "yaml":
      return [yaml()];
    case "bash":
      return [StreamLanguage.define(shell)];
    case "dockerfile":
      return [StreamLanguage.define(dockerFile)];
    case "diff":
      return [StreamLanguage.define(diff)];
    case "plaintext":
    default:
      return [];
  }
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

export function CodeMirrorEditor({
  value,
  onChange,
  language = "javascript",
  readOnly = false,
  wrapLines = false,
  showLineNumbers = true,
  autoHeight = false,
  onRun,
  className = "",
}: CodeMirrorEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);

  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const langExt = getLanguageExtension(language);

    const extensions: Extension[] = readOnly
      ? [
          ...(showLineNumbers ? [lineNumbers()] : []),
          highlightSpecialChars(),
          drawSelection(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          bracketMatching(),
          ...langExt,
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
          ...langExt,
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
    // Recreate editor only when structural config changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
}
