/* tslint:disable */
/* eslint-disable */
export const memory: WebAssembly.Memory;
export const has_hyphenation_data: (a: number, b: number) => number;
export const init_panic_hook: () => void;
export const kp_break_pass: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number) => [number, number];
export const layout_paragraph: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number) => any;
export const layout_paragraph_for_font: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number) => any;
export const layout_runs: (a: any, b: any, c: number, d: number, e: any, f: any) => [number, number, number];
export const load_hyphenation_data: (a: number, b: number, c: number, d: number) => [number, number];
export const measure_word_width: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
export const prepare_runs: (a: any, b: any) => [number, number, number];
export const register_layout_font: (a: number, b: number) => number;
export const unregister_layout_font: (a: number) => number;
export const wasm_build_id: () => [number, number];
export const __wbindgen_malloc: (a: number, b: number) => number;
export const __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
export const __wbindgen_free: (a: number, b: number, c: number) => void;
export const __wbindgen_exn_store: (a: number) => void;
export const __externref_table_alloc: () => number;
export const __wbindgen_externrefs: WebAssembly.Table;
export const __externref_table_dealloc: (a: number) => void;
export const __wbindgen_start: () => void;
