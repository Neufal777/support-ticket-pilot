/**
 * A tiny template language for prompts and comment texts kept in the project file.
 *
 *   {{name}}                 the value of `name` (empty when missing)
 *   {{#name}} … {{/name}}    the block when `name` is truthy (non-empty string, true, non-zero, non-empty array)
 *   {{^name}} … {{/name}}    the block when `name` is falsy
 *
 * Blocks may nest, also with the same name. A template is a string, or an array of lines joined with "\n" (easier to
 * read and edit in JSON).
 */
export type TemplateText = string | string[];
export type TemplateVars = Record<string, unknown>;

export const templateText = (t: TemplateText | undefined): string => (Array.isArray(t) ? t.join("\n") : (t ?? ""));

const truthy = (v: unknown) => (Array.isArray(v) ? v.length > 0 : Boolean(v));

const TAG = /\{\{([#^/]?)\s*([\w.-]+)\s*\}\}/g;

function renderPart(src: string, vars: TemplateVars): string {
  let out = "";
  let i = 0;
  TAG.lastIndex = 0;
  for (;;) {
    TAG.lastIndex = i;
    const m = TAG.exec(src);
    if (!m) return out + src.slice(i);
    out += src.slice(i, m.index);
    const [whole, kind, name] = m;
    if (!kind) {
      const v = vars[name];
      out += v === undefined || v === null ? "" : String(v);
      i = m.index + whole.length;
      continue;
    }
    if (kind === "/") throw new Error(`Template: closing {{/${name}}} without an opening tag`);
    // Find the matching close, counting nested blocks of the same name.
    let depth = 1;
    let j = m.index + whole.length;
    let close: RegExpExecArray | null = null;
    const inner = new RegExp(`\\{\\{([#^/])\\s*${name.replace(/[.-]/g, "\\$&")}\\s*\\}\\}`, "g");
    inner.lastIndex = j;
    for (;;) {
      const n = inner.exec(src);
      if (!n) throw new Error(`Template: {{${kind}${name}}} is never closed`);
      if (n[1] === "/") depth--;
      else depth++;
      if (depth === 0) {
        close = n;
        break;
      }
    }
    const body = src.slice(j, close.index);
    const show = kind === "#" ? truthy(vars[name]) : !truthy(vars[name]);
    if (show) out += renderPart(body, vars);
    i = close.index + close[0].length;
    j = i;
  }
}

export function renderTemplate(t: TemplateText | undefined, vars: TemplateVars = {}): string {
  return renderPart(templateText(t), vars);
}

/** `{name}` placeholders in short URL / path patterns (single braces): "https://x/{id}". */
export function fillPattern(pattern: string, vars: Record<string, string | number | undefined>): string {
  return pattern.replace(/\{(\w+)\}/g, (_, k: string) => (vars[k] === undefined ? "" : String(vars[k])));
}
