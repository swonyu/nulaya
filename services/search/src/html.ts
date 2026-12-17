/** Bounded callers supply HTML; every scan advances monotonically, including malformed tags. */
type Tag = {name: string; closing: boolean; attributes: string; end: number};
const whitespace = (character: string) => character === ' ' || character === '\t' || character === '\n' || character === '\r' || character === '\f';
const nameCharacter = (character: string) => /[A-Za-z0-9:-]/.test(character);
const rawTextNames = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);

function tagAt(html: string, start: number): {tag?: Tag; next: number} {
  let position = start + 1;
  const closing = html[position] === '/';
  if (closing) position++;
  if (!/[A-Za-z]/.test(html[position] ?? '')) return {next: position};
  const nameStart = position;
  while (position < html.length && nameCharacter(html[position])) position++;
  const name = html.slice(nameStart, position).toLowerCase();
  const attributesStart = position;
  if (position < html.length && !whitespace(html[position]) && html[position] !== '/' && html[position] !== '>') return {next: position};
  let quote = '';
  for (; position < html.length; position++) {
    const character = html[position];
    if (quote) { if (character === quote) quote = ''; continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    // A new opening marker ends this malformed tag, without rescanning its prefix.
    if (character === '<') return {next: position};
    if (character === '>') return {tag: {name, closing, attributes: html.slice(attributesStart, position), end: position + 1}, next: position + 1};
  }
  return {next: html.length};
}

function rawTextEnd(html: string, position: number, name: string): {start: number; end: number} | undefined {
  for (;;) {
    const start = html.indexOf('</', position);
    if (start < 0) return undefined;
    if (html.slice(start + 2, start + 2 + name.length).toLowerCase() !== name) { position = start + 2; continue; }
    const boundary = html[start + 2 + name.length];
    if (boundary !== '>' && boundary !== '/' && !whitespace(boundary)) { position = start + 2; continue; }
    const parsed = tagAt(html, start);
    if (parsed.tag?.closing && parsed.tag.name === name) return {start, end: parsed.tag.end};
    position = Math.max(start + 2, parsed.next);
  }
}

/** Only actual opening tags are returned; comments and raw-text elements cannot forge metadata. */
export function* htmlElements(html: string, wanted: 'script' | 'meta'): Generator<{attributes: string; text: string}> {
  let position = 0;
  while (position < html.length) {
    const start = html.indexOf('<', position);
    if (start < 0) return;
    if (html.startsWith('<!--', start)) {
      const end = html.indexOf('-->', start + 4);
      if (end < 0) return;
      position = end + 3;
      continue;
    }
    if (html.startsWith('<!', start) || html.startsWith('<?', start)) {
      // Declarations and bogus comments do not expose metadata-looking content inside them.
      let quote = '';
      position = start + 2;
      for (; position < html.length; position++) {
        const character = html[position];
        if (quote) { if (character === quote) quote = ''; continue; }
        if (character === '"' || character === "'") { quote = character; continue; }
        if (character === '>') { position++; break; }
      }
      continue;
    }
    const parsed = tagAt(html, start);
    position = Math.max(start + 1, parsed.next);
    const tag = parsed.tag;
    if (!tag || tag.closing) continue;
    if (tag.name === 'plaintext') return;
    if (rawTextNames.has(tag.name)) {
      const end = rawTextEnd(html, tag.end, tag.name);
      if (!end) return;
      if (tag.name === wanted) yield {attributes: tag.attributes, text: html.slice(tag.end, end.start)};
      position = end.end;
    } else if (tag.name === wanted) yield {attributes: tag.attributes, text: ''};
  }
}

/** Parse attribute data without executing or interpreting it; HTML uses the first duplicate. */
export function htmlAttributes(attributes: string): Map<string, string> {
  const result = new Map<string, string>();
  let position = 0;
  while (position < attributes.length) {
    while (position < attributes.length && (whitespace(attributes[position]) || attributes[position] === '/')) position++;
    const start = position;
    while (position < attributes.length && !whitespace(attributes[position]) && !/['"=<>\x60/]/.test(attributes[position])) position++;
    if (position === start) { position++; continue; }
    const name = attributes.slice(start, position).toLowerCase();
    while (position < attributes.length && whitespace(attributes[position])) position++;
    let value = '';
    if (attributes[position] === '=') {
      position++;
      while (position < attributes.length && whitespace(attributes[position])) position++;
      const quote = attributes[position];
      if (quote === '"' || quote === "'") {
        const valueStart = ++position;
        while (position < attributes.length && attributes[position] !== quote) position++;
        value = attributes.slice(valueStart, position);
        if (position < attributes.length) position++;
      } else {
        const valueStart = position;
        while (position < attributes.length && !whitespace(attributes[position])) position++;
        value = attributes.slice(valueStart, position);
      }
    }
    if (!result.has(name)) result.set(name, value);
  }
  return result;
}

/** Same plain-text tag removal as the former regex, without repeated failed suffix scans. */
export function stripMarkup(value: string): string {
  const pieces: string[] = [];
  let position = 0;
  for (;;) {
    const start = value.indexOf('<', position);
    if (start < 0) { pieces.push(value.slice(position)); break; }
    const end = value.indexOf('>', start + 1);
    if (end < 0) { pieces.push(value.slice(position)); break; }
    pieces.push(value.slice(position, start));
    position = end + 1;
  }
  return pieces.join('');
}
