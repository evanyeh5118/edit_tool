'use strict';

// The renderer sends a one-based line number, not an offset from its textarea:
// textareas normalize CRLF/CR to LF, while the stored snapshot does not.
function splitBeforeLine(source, line) {
  const invalid = () => new Error('Choose a line with source text both above it and at or below it.');
  if (!Number.isSafeInteger(line) || line < 2) throw invalid();
  const newline = /\r\n|\r|\n/g;
  for (let n = 1; n < line; n++) if (!newline.exec(source)) throw invalid();
  const index = newline.lastIndex;
  if (index >= source.length) throw invalid();
  return [source.slice(0, index), source.slice(index)];
}

module.exports = { splitBeforeLine };
