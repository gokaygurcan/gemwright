// Reading ServUO's C# for the rules build (build-rules.ts, rules-tables.ts).
// C# without its comments (code left disabled in a comment is no rule), strings kept whole.
export const uncommented = (text: string) =>
  text.replace(/("(?:[^"\\\n]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (_match, string) => string ?? '');
export const hex = (text: string) => [...text.matchAll(/0x[0-9a-f]+/gi)].map((m) => Number(m[0]));
// A class's whole body, nested classes included, by matching braces (strings skipped).
export function bodyAt(text: string, from: number) {
  let depth = 0;
  let open = -1;
  for (let i = text.indexOf('{', from); i >= 0 && i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i = text.indexOf('"', i + 1);
      if (i < 0) break;
      continue;
    }
    if (c === '{') {
      depth++;
      if (open < 0) open = i;
    } else if (c === '}' && --depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}
// A vendor's code as it runs in Britannia: a branch on `IsTokunoVendor` or `IsStygianVendor` (the
// vendor stands on Tokuno or Ter Mur) is taken as false.
export function britannian(body: string) {
  const condition = /if\s*\(\s*(!?)\s*(?:this\.)?Is(?:Tokuno|Stygian)Vendor\s*\)/g;
  const statement = (at: number) => {
    const start = body.slice(at).search(/\S/) + at;
    const end = body[start] === '{' ? start + bodyAt(body, start).length : body.indexOf(';', start) + 1;
    return { start, end };
  };
  for (let found = condition.exec(body); found; found = condition.exec(body)) {
    const then = statement(found.index + found[0].length);
    const elseAt = /^\s*else\b/.exec(body.slice(then.end));
    const otherwise = elseAt ? statement(then.end + elseAt[0].length) : null;
    const kept = found[1]
      ? body.slice(then.start, then.end)
      : otherwise
        ? body.slice(otherwise.start, otherwise.end)
        : '';
    body = body.slice(0, found.index) + kept + body.slice(otherwise?.end ?? then.end);
    condition.lastIndex = found.index;
  }
  return body;
}
