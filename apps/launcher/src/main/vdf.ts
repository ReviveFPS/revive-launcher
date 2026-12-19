// A small reader for Valve's text KeyValues format (libraryfolders.vdf, appmanifest_*.acf).

export interface VdfObject {
  [key: string]: string | VdfObject;
}

type Token = { type: 'string'; value: string } | { type: 'open' } | { type: 'close' };

function* tokenize(text: string): Generator<Token> {
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"') {
      let value = '';
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) {
          const next = text[i + 1]!;
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next;
          i += 2;
        } else {
          value += text[i];
          i++;
        }
      }
      i++; // closing quote
      yield { type: 'string', value };
    } else if (ch === '{') {
      i++;
      yield { type: 'open' };
    } else if (ch === '}') {
      i++;
      yield { type: 'close' };
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (/\s/.test(ch)) {
      i++;
    } else {
      // Unquoted token (allowed by the format, rare in Steam files).
      let value = '';
      while (i < text.length && !/[\s{}"]/.test(text[i]!)) value += text[i++];
      yield { type: 'string', value };
    }
  }
}

/** Parses KeyValues text into nested objects. Malformed input yields whatever parsed before the problem. */
export function parseVdf(text: string): VdfObject {
  const root: VdfObject = {};
  const stack: VdfObject[] = [root];
  let pendingKey: string | null = null;
  for (const token of tokenize(text)) {
    const current = stack[stack.length - 1]!;
    if (token.type === 'string') {
      if (pendingKey === null) {
        pendingKey = token.value;
      } else {
        current[pendingKey] = token.value;
        pendingKey = null;
      }
    } else if (token.type === 'open') {
      const child: VdfObject = {};
      if (pendingKey !== null) current[pendingKey] = child;
      stack.push(child);
      pendingKey = null;
    } else if (stack.length > 1) {
      stack.pop();
      pendingKey = null;
    }
  }
  return root;
}

/** Case-insensitive child lookup (Steam is not consistent about key case). */
export function vdfGet(object: VdfObject | undefined, key: string): string | VdfObject | undefined {
  if (!object) return undefined;
  const wanted = key.toLowerCase();
  for (const [k, v] of Object.entries(object)) if (k.toLowerCase() === wanted) return v;
  return undefined;
}

export function vdfObject(value: string | VdfObject | undefined): VdfObject | undefined {
  return typeof value === 'object' ? value : undefined;
}

export function vdfString(value: string | VdfObject | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
