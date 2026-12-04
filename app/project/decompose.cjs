'use strict';

// A conservative lexical splitter, not a TeX interpreter. All offsets index the
// original string; titles are the only text the splitter synthesizes.
const heading = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?[ \t]*(?:\[[^\]\r\n]*\][ \t]*)?\{([^{}\r\n]+)\}/y;
const ranks = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const environments = new Set(`abstract equation equation* align align* alignat alignat* aligned gather gather* gathered multline multline* split cases array matrix pmatrix bmatrix Bmatrix vmatrix Vmatrix displaymath math itemize enumerate description quote quotation verse center flushleft flushright figure figure* table table* tabular tabular* tabularx longtable minipage theorem lemma proof definition proposition corollary example remark`.split(' '));
const opaque = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment']);
const unsupported = new Set(`catcode makeatletter makeatother ExplSyntaxOn ExplSyntaxOff csname endcsname scantokens endlinechar everypar obeylines obeyspaces def gdef edef xdef input include usepackage documentclass newcommand renewcommand providecommand newenvironment renewenvironment DeclareRobustCommand begingroup endgroup bgroup egroup`.split(' '));
const preambleOnly = new Set(['usepackage', 'documentclass', 'newcommand', 'renewcommand', 'providecommand', 'newenvironment', 'renewenvironment', 'DeclareRobustCommand']);
const MAX_PARTS = 100;

function scan(source) {
  const commands = /\\([a-zA-Z]+|[^\r\n])/y;
  const env = /[ \t]*\{([a-zA-Z*]+)\}/y;
  const word = /[^\s]/;
  const lines = /[^\r\n]*(?:\r\n|\n|\r|$)/y;
  const headings = [], paragraphs = [];
  const stack = [];
  let bodyStart = 0, bodyEnd = source.length;
  let hasDocument = false, closedDocument = false, preambleCommand = false;
  let braces = 0, brackets = 0, math = '', lineStart = 0, firstContent = 0, previousBlank = false, lineEnd = 0;
  for (let i = 0; i < source.length;) {
    if (i >= lineEnd) {
      lines.lastIndex = i;
      const line = lines.exec(source)[0];
      lineStart = i;
      lineEnd = i + line.length;
      const content = line.search(word);
      const blank = content < 0;
      firstContent = lineStart + content;
      if (previousBlank && !blank && !braces && !brackets && !math && !stack.length && !closedDocument && !/^\s*[\[{%]/.test(line)) {
        paragraphs.push(i);
      }
      previousBlank = blank;
    }
    const ch = source[i];
    if (ch === '%') { i = lineEnd; previousBlank = false; continue; }
    if (ch === '\\') {
      commands.lastIndex = i;
      const token = commands.exec(source);
      if (!token) return null;
      const name = token[1];
      const after = commands.lastIndex;
      if (/^(?:if|else$|or$|fi$)/.test(name)) return null;
      if (unsupported.has(name)) {
        if (hasDocument || !preambleOnly.has(name)) return null;
        preambleCommand = true;
      }
      if (name === 'verb' || name === 'lstinline') {
        const start = after + Number(source[after] === '*');
        const delimiter = source[start];
        if (!delimiter || /\s/.test(delimiter) || (name === 'lstinline' && /[\[{]/.test(delimiter))) return null;
        const end = source.indexOf(delimiter, start + 1);
        if (end < 0 || end >= lineEnd) return null;
        i = end + 1;
        continue;
      }
      if (name === '(' || name === '[') {
        if (math) return null;
        math = name === '(' ? ')' : ']';
      } else if (name === ')' || name === ']') {
        if (math !== name) return null;
        math = '';
      } else if (name === 'begin' || name === 'end') {
        env.lastIndex = after;
        const match = env.exec(source);
        if (!match || env.lastIndex > lineEnd) return null;
        const kind = match[1];
        if (kind === 'document') {
          if (braces || brackets || math || stack.length) return null;
          if (name === 'begin' && !hasDocument) { hasDocument = true; bodyStart = env.lastIndex; }
          else if (name === 'end' && hasDocument && !closedDocument) { closedDocument = true; bodyEnd = i; break; }
          else return null;
        } else if (opaque.has(kind) && name === 'begin') {
          const endLine = new RegExp(`(?:\\r\\n|\\r|\\n)[ \\t]*\\\\end\\{${kind.replace('*', '\\*')}\\}[ \\t]*(?:%[^\\r\\n]*)?(?=\\r|\\n|$)`, 'g');
          endLine.lastIndex = env.lastIndex;
          const end = endLine.exec(source);
          if (!end) return null;
          i = endLine.lastIndex;
          if (source.slice(i, i + 2) === '\r\n') i += 2;
          else if (i < source.length) i++;
          lineEnd = i;
          previousBlank = false;
          continue;
        } else if (!environments.has(kind)) return null;
        else if (name === 'begin') stack.push(kind);
        else if (stack.pop() !== kind) return null;
        i = env.lastIndex;
        continue;
      } else if (!stack.length && !braces && !brackets && !math && !closedDocument && i === firstContent) {
        heading.lastIndex = i;
        const match = heading.exec(source);
        if (match) headings.push({ start: lineStart, rank: ranks.indexOf(match[1]), title: match[2].replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, 100) });
      }
      i = after;
      continue;
    }
    if (ch === '{') braces++;
    if (ch === '}' && --braces < 0) return null;
    // Square brackets are conservatively protected, including ordinary prose.
    if (!braces && ch === '[') brackets++;
    if (!braces && ch === ']' && brackets) brackets--;
    if (ch === '$') {
      const delimiter = source[i + 1] === '$' ? '$$' : '$';
      if (math && math !== delimiter) return null;
      math = math ? '' : delimiter;
      i += delimiter.length;
    } else i++;
  }
  if (braces || brackets || math || stack.length || (hasDocument !== closedDocument) || (preambleCommand && !hasDocument)) return null;
  return { bodyStart, bodyEnd, headings, paragraphs };
}

function proposeDecomposition(source) {
  const result = scan(source);
  if (!result) return null;
  const { bodyStart, bodyEnd, headings, paragraphs } = result;
  const bodyHeadings = headings.filter(({ start }) => start >= bodyStart && start < bodyEnd);
  const rank = bodyHeadings.reduce((best, item) => Math.min(best, item.rank), Infinity);
  const major = bodyHeadings.filter(item => item.rank === rank);
  const first = major[0];
  const starts = [{ start: bodyStart }];
  const mergeOpening = first && !source.slice(bodyStart, first.start).trim();
  if (mergeOpening) starts[0].title = first.title;
  for (const item of major) {
    if (item.start > bodyStart && (item !== first || !mergeOpening)) starts.push(item);
  }
  if (starts.length === 1) {
    const content = source.slice(bodyStart, bodyEnd);
    const firstText = bodyStart + content.search(/\S/);
    const textEnd = bodyStart + content.trimEnd().length;
    for (const start of paragraphs) {
      if (firstText >= bodyStart && start > firstText && start < textEnd) starts.push({ start });
      if (starts.length > MAX_PARTS) return null;
    }
  }
  if (starts.length < 2 || starts.length > MAX_PARTS) return null;
  return {
    prefix: source.slice(0, bodyStart), suffix: source.slice(bodyEnd),
    parts: starts.map(({ start, title }, index) => {
      const end = starts[index + 1]?.start ?? bodyEnd;
      return { title: title || (index === 0 && major.length && starts.length > 1 ? 'Opening' : `Part ${index + 1}`), start, end };
    }),
  };
}

// Optional proposals may name or group locally vetted slices, but cannot supply
// replacement text or introduce arbitrary boundaries. No provider is called here.
function materializeDecomposition(source, proposal) {
  const local = proposeDecomposition(source);
  if (!local) return null;
  const { prefix, suffix } = local;
  const parts = proposal === undefined ? local.parts : proposal?.parts;
  const boundaries = new Set(local.parts.map(part => part.end));
  let position = prefix.length;
  if (!Array.isArray(parts) || parts.length < 2 || parts.length > local.parts.length) throw new Error('Invalid decomposition proposal.');
  const slices = parts.map(part => {
    if (!part || part.start !== position || !boundaries.has(part.end) || part.end <= position ||
      typeof part.title !== 'string' || part.title.length > 100 || !part.title.trim() || /[\x00-\x1f]/.test(part.title)) {
      throw new Error('Invalid decomposition proposal.');
    }
    position = part.end;
    return { title: part.title, latex: source.slice(part.start, part.end) };
  });
  if (prefix + slices.map(part => part.latex).join('') + suffix !== source) {
    throw new Error('Decomposition failed the exact round-trip check.');
  }
  return { prefix, suffix, parts: slices };
}

module.exports = { proposeDecomposition, materializeDecomposition };
