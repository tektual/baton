// Safe JSON/JSONC-ish parser. It never evaluates config text.
export function parseJsonish(text) {
  const stripped = stripComments(String(text));
  try { return JSON.parse(stripped); } catch {}
  const quotedKeys = stripped
    .replace(/([{,]\s*)([A-Za-z_$][\w$-]*)(\s*:)/g, '$1"$2"$3')
    .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, s) => JSON.stringify(s.replace(/\\'/g, "'")))
    .replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(quotedKeys);
}

function stripComments(input) {
  let out = '';
  let inString = false;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];
    if (inString) {
      out += ch;
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) { inString = false; quote = ''; }
      continue;
    }
    if (ch === '"' || ch === "'") { inString = true; quote = ch; out += ch; continue; }
    if (ch === '/' && next === '/') { while (i < input.length && input[i] !== '\n') i++; out += '\n'; continue; }
    if (ch === '/' && next === '*') { i += 2; while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i++; i++; out += ' '; continue; }
    out += ch;
  }
  return out;
}
