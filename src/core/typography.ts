// CSS accepts named stretches as well as percentages. The OpenType wdth
// coordinate is a percentage of normal width.
const stretches = new Map([
  ["ultra-condensed", 50], ["extra-condensed", 62.5], ["condensed", 75],
  ["semi-condensed", 87.5], ["normal", 100], ["semi-expanded", 112.5],
  ["expanded", 125], ["extra-expanded", 150], ["ultra-expanded", 200],
]);

export function stretchPercent(value: string | number): number {
  if (typeof value === "number") return value;
  const css = value.trim().toLowerCase();
  return stretches.get(css) ?? (parseFloat(css) || 100);
}

// A single-direction paragraph may contain several scripts. The engine
// selects a shaper for each script run. Directional controls still need bidi.
const controls = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const horizontal = /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Georgian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Common}\p{Script=Inherited}]/u;
const rightToLeft = /[^\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Common}\p{Script=Inherited}]/u;

export function rtlText(text: string): boolean {
  return /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text);
}

export function supportedText(text: string): boolean {
  return !controls.test(text) && !(rtlText(text) ? rightToLeft : horizontal).test(text);
}
