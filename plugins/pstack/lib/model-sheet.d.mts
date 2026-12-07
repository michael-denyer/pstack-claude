export function decodeSheetBytes(bytes: Buffer): string | undefined;
export function splitSheetLines(text: string): string[];
export function readSheetText(file: string): string | undefined;
export function hasExactSheetLine(textOrLines: string | readonly string[] | undefined, line: string): boolean;
export function isSessionHookOff(textOrLines: string | readonly string[] | undefined): boolean;
