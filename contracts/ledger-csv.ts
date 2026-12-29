export function csvCell(value: unknown): string {
  const text = String(value ?? '');
  // Quoting alone does not stop a spreadsheet from executing imported formulas.
  // Preserve signed numeric amounts while escaping untrusted store/note text.
  const formula = /^[\s\u0000-\u001f\uFEFF]*[=+@＝＋＠－-]/.test(text) && !/^-?\d+(?:\.\d+)?$/.test(text);
  return `"${(formula || /^[\t\r\n]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
}
