import { useMemo, type ReactNode } from "react";
import { marked, type Token, type Tokens } from "marked";
import { CodeBlock } from "./CodeBlock";
import { slugifyHeading } from "../lib/markdownUtils";

export {
  slugifyHeading,
  extractExerciseHeadings,
  splitExerciseSections,
  type MarkdownHeadingItem,
  type ExerciseSection,
} from "../lib/markdownUtils";

function renderInlineTokens(tokens: Token[] | undefined, prefix: string): ReactNode {
  if (!tokens?.length) return null;
  return tokens.map((tok, i) => {
    const key = `${prefix}-${i}`;
    switch (tok.type) {
      case "strong":
        return (
          <strong key={key} className="font-semibold text-zinc-100">
            {renderInlineTokens((tok as Tokens.Strong).tokens, key)}
          </strong>
        );
      case "em":
        return (
          <em key={key} className="italic text-zinc-200">
            {renderInlineTokens((tok as Tokens.Em).tokens, key)}
          </em>
        );
      case "del":
        return (
          <del key={key} className="text-zinc-500 line-through">
            {renderInlineTokens((tok as Tokens.Del).tokens, key)}
          </del>
        );
      case "codespan":
        return (
          <code key={key} className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-xs text-emerald-300">
            {(tok as Tokens.Codespan).text}
          </code>
        );
      case "link": {
        const link = tok as Tokens.Link;
        return (
          <a
            key={key}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-emerald-400 underline decoration-emerald-700 underline-offset-2 hover:text-emerald-300"
          >
            {renderInlineTokens(link.tokens, key) ?? link.text}
          </a>
        );
      }
      case "br":
        return <br key={key} />;
      case "escape":
        return (tok as Tokens.Escape).text;
      case "text": {
        const t = tok as Tokens.Text;
        return t.tokens ? renderInlineTokens(t.tokens, key) : t.text.replace(/\\\$/g, "$");
      }
      default:
        return "raw" in tok ? String(tok.raw).replace(/\\\$/g, "$") : null;
    }
  });
}

const HEADING_CLASSES: Record<number, string> = {
  1: "scroll-mt-20 pt-2 text-2xl font-bold text-zinc-100",
  2: "scroll-mt-20 border-b border-zinc-800/80 pb-1.5 pt-3 text-xl font-bold text-zinc-100",
  3: "scroll-mt-20 pt-2 text-lg font-semibold text-zinc-100",
  4: "scroll-mt-20 pt-1 text-base font-semibold text-zinc-200",
};

export function MarkdownContent({ content }: { content: string }) {
  const rendered = useMemo(() => {
    const tokens = marked.lexer(content.replace(/\r\n/g, "\n"));
    const slugCounts = new Map<string, number>();

    const nextHeadingId = (rawText: string, idx: number) => {
      const base = slugifyHeading(rawText) || `heading-${idx}`;
      const count = slugCounts.get(base) ?? 0;
      slugCounts.set(base, count + 1);
      return count === 0 ? base : `${base}-${count + 1}`;
    };

    const renderBlock = (tok: Token, idx: number, prefix = "b"): ReactNode => {
      const key = `${prefix}-${idx}`;
      switch (tok.type) {
        case "space":
          return null;
        case "heading": {
          const h = tok as Tokens.Heading;
          const id = nextHeadingId(h.text, idx);
          const Tag = (`h${Math.min(Math.max(h.depth, 1), 6)}`) as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
          return (
            <Tag key={key} id={id} className={HEADING_CLASSES[h.depth] ?? HEADING_CLASSES[4]}>
              {renderInlineTokens(h.tokens, key)}
            </Tag>
          );
        }
        case "code": {
          const c = tok as Tokens.Code;
          return (
            <div key={key} className="my-2">
              <CodeBlock code={c.text} language={c.lang || undefined} />
            </div>
          );
        }
        case "blockquote": {
          const bq = tok as Tokens.Blockquote;
          return (
            <blockquote key={key} className="border-l-2 border-emerald-500/60 bg-zinc-900/50 py-1.5 pl-4 pr-3 text-sm text-zinc-300">
              {bq.tokens.map((t, j) => renderBlock(t, j, `${key}-q`))}
            </blockquote>
          );
        }
        case "hr":
          return <hr key={key} className="my-4 border-zinc-800" />;
        case "list": {
          const list = tok as Tokens.List;
          const Tag = list.ordered ? "ol" : "ul";
          return (
            <Tag key={key} className={`space-y-1.5 pl-5 text-sm leading-relaxed text-zinc-300 ${list.ordered ? "list-decimal" : "list-disc"}`}>
              {list.items.map((item, j) => (
                <li key={`${key}-li-${j}`}>
                  {item.tokens.map((t, k) =>
                    t.type === "text"
                      ? renderInlineTokens((t as Tokens.Text).tokens, `${key}-${j}-${k}`) ?? (t as Tokens.Text).text
                      : renderBlock(t, k, `${key}-${j}`)
                  )}
                </li>
              ))}
            </Tag>
          );
        }
        case "table": {
          const tbl = tok as Tokens.Table;
          return (
            <div key={key} className="my-3 overflow-x-auto rounded-lg border border-zinc-800">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-zinc-900/90 text-zinc-200">
                  <tr>
                    {tbl.header.map((cell, j) => (
                      <th key={j} className="border-b border-zinc-800 px-3 py-2 font-semibold">
                        {renderInlineTokens(cell.tokens, `${key}-th-${j}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70 bg-zinc-950/60 text-zinc-300">
                  {tbl.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, c) => (
                        <td key={c} className="px-3 py-2 align-top">
                          {renderInlineTokens(cell.tokens, `${key}-td-${r}-${c}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        case "paragraph": {
          const p = tok as Tokens.Paragraph;
          return (
            <p key={key} className="text-sm leading-relaxed text-zinc-300">
              {renderInlineTokens(p.tokens, key)}
            </p>
          );
        }
        default:
          return "raw" in tok && String(tok.raw).trim() ? (
            <p key={key} className="text-sm leading-relaxed text-zinc-300">{String(tok.raw)}</p>
          ) : null;
      }
    };

    return tokens.map((t, i) => renderBlock(t, i));
  }, [content]);

  return <div className="space-y-3">{rendered}</div>;
}
