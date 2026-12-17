import { realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';

/** A release policy must stay inside the website after resolving filesystem links. */
export async function resolveReleasePolicy(root, source) {
  const candidate = resolve(root, source);
  const lexical = relative(root, candidate);
  if (lexical.startsWith('..') || isAbsolute(lexical)) throw new Error('Release policy must be a reviewed file inside website/.');
  const [canonicalRoot, canonicalFile] = await Promise.all([realpath(root), realpath(candidate)]);
  const actual = relative(canonicalRoot, canonicalFile);
  if (actual.startsWith('..') || isAbsolute(actual)) throw new Error('Release policy symlink resolves outside website/.');
  return canonicalFile;
}

/** The supported policy format is explicit; unconsumed prose must never disappear silently. */
export function policySections(markdown, language) {
  const title = language === 'ar' ? 'العربية' : 'English';
  const content = markdown.replace(/\r\n?/g, '\n');
  if ([...content.matchAll(new RegExp(`^## ${title}$`, 'gm'))].length !== 1) {
    throw new Error(`Policy must contain exactly one ## ${title} section.`);
  }
  const section = content.match(new RegExp(`^## ${title}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm'))?.[1];
  if (!section) throw new Error(`Policy must contain a complete ## ${title} section.`);
  const firstHeading = section.search(/^### /m);
  if (firstHeading < 0 || section.slice(0, firstHeading).trim()) {
    throw new Error(`Policy ${title} introduction needs a ### heading; refusing to omit unheaded text.`);
  }
  const sections = [];
  for (const match of section.matchAll(/^### (.+)\n([\s\S]*?)(?=^### |$(?![\s\S]))/gm)) {
    const paragraphs = match[2].trim().split(/\n\s*\n/).map(p => p.replace(/\n/g, ' ').trim()).filter(Boolean);
    if (!paragraphs.length) throw new Error(`Empty policy section: ${match[1]}`);
    sections.push({title: match[1].trim(), paragraphs});
  }
  if (sections.length < 5) throw new Error(`Policy has too few ${language} sections for a complete notice.`);
  return sections;
}
