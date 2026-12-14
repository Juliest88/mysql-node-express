/** Locale-independent UTF-16 ordering for paths, references and diagnostics. */
export function compareLexical(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
