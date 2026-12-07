// Shared model sheet decoder for in-process JS/TS runtime adapters (Pi, OMP,
// OpenCode). Zero external dependencies so every plugin loader can import it
// directly.
//
// Grammar (matching tests/session-hook-sheets.mjs and read-sheet.sh):
// - UTF-16 LE when the file begins with 0xFF 0xFE (PowerShell 5.1 `>`);
//   malformed UTF-16 LE counts as absent (returns undefined).
// - UTF-8 otherwise.
// - Drop at most one leading U+FEFF BOM.
// - Lines end at LF, dropping at most one CR directly before each LF; any
//   other CR (including a lone CR at EOF) and any NUL stay in the line.
import { readFileSync } from "node:fs";

export function decodeSheetBytes(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xfe) return bytes.toString("utf8");
  try {
    // ignoreBOM keeps the byte-order mark so splitSheetLines drops at most one,
    // matching the UTF-8 path (two BOMs stay as one leading BOM).
    return new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function splitSheetLines(text) {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/);
}

export function readSheetText(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return undefined;
  }
  return decodeSheetBytes(bytes);
}

export function hasExactSheetLine(textOrLines, line) {
  if (textOrLines === undefined) return false;
  const lines = Array.isArray(textOrLines) ? textOrLines : splitSheetLines(textOrLines);
  return lines.includes(line);
}

export function isSessionHookOff(textOrLines) {
  return hasExactSheetLine(textOrLines, "session hook: off");
}
