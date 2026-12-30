/** Keep identical lines distinct without remounting later lines when earlier breaks move. */
export function keyedLines<T extends { text: string }>(
  lines: readonly T[],
): { key: string; line: T }[] {
  const occurrences = new Map<string, number>();
  return lines.map((line) => {
    const count = occurrences.get(line.text) ?? 0;
    occurrences.set(line.text, count + 1);
    return { key: `${count}:${line.text}`, line };
  });
}
