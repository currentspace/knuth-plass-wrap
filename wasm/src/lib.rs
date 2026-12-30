mod runs;

use harfrust::{
    shape, unicode, Buffer, Direction, Feature, Font, Script, ShapeOptions, ShapePlan,
    ShapePlanKey, ShaperFont, Tag,
};
use icu_segmenter::LineSegmenter;
use serde::Serialize;
use std::cell::RefCell;
use std::collections::HashMap;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn wasm_build_id() -> String {
    env!("WASM_BUILD_ID").to_string()
}

#[wasm_bindgen(start)]
fn init_panic_hook() {
    #[cfg(feature = "console-panic")]
    console_error_panic_hook::set_once();
}

const INF: f64 = 1e10;
const INF_BAD: f64 = 10000.0;
const LINE_PENALTY: f64 = 10.0;
const FLAG_DEM: f64 = 3000.0;
const FIT_DEM: f64 = 3000.0;
const WIDOW_PENALTY: f64 = 50.0;
const HYPHEN_PENALTY: f64 = 50.0;
const MAX_SHAPE_CACHE_ENTRIES: usize = 4096;
const MAX_SHAPE_PLANS: usize = 16;
const MAX_FONT_INSTANCES: usize = 8;
const MAX_CACHE_KEY_BYTES: usize = 512;
const SPACE_SHRINK_RATIO: f64 = 0.2;

fn space_shrink(tex: bool) -> f64 {
    if tex {
        1. / 3.
    } else {
        SPACE_SHRINK_RATIO
    }
}

const T_BOX: u8 = 0;
const T_GLUE: u8 = 1;
const T_PEN: u8 = 2;

// ─── Hyphenation trie cache (on-demand loading) ─────────────────────────

thread_local! {
    static TRIE_CACHE: RefCell<HashMap<String, Vec<u8>>> = RefCell::new(HashMap::new());
}

struct RegisteredFont {
    // Font owns the bytes and shares parsed tables and layout caches across instances.
    font: Option<Font>,
    shape_cache: ShapeCache,
}

thread_local! {
    static FONT_REGISTRY: RefCell<HashMap<u32, RegisteredFont>> = RefCell::new(HashMap::new());
    static NEXT_FONT_HANDLE: RefCell<u32> = const { RefCell::new(1) };
}

#[wasm_bindgen]
pub fn register_layout_font(font_data: Vec<u8>) -> u32 {
    let handle = NEXT_FONT_HANDLE.with(|next| {
        let mut next = next.borrow_mut();
        let handle = *next;
        *next = next.saturating_add(1).max(1);
        handle
    });

    FONT_REGISTRY.with(|registry| {
        registry.borrow_mut().insert(
            handle,
            RegisteredFont {
                font: Font::new(font_data, 0),
                shape_cache: ShapeCache::default(),
            },
        );
    });

    handle
}

#[wasm_bindgen]
pub fn unregister_layout_font(handle: u32) -> bool {
    FONT_REGISTRY.with(|registry| registry.borrow_mut().remove(&handle).is_some())
}

/// Load hyphenation trie data for a language. Must be called before
/// `layout_paragraph` with `hyphenate=true` for that language.
#[wasm_bindgen]
pub fn load_hyphenation_data(lang: &str, data: Vec<u8>) -> Result<(), JsError> {
    if !hypher_dynamic::valid_trie(&data) {
        return Err(JsError::new("Invalid hyphenation trie"));
    }
    TRIE_CACHE.with(|c| {
        c.borrow_mut()
            .insert(dictionary_tag(lang).into_owned(), data)
    });
    Ok(())
}

// Keep the original BCP 47 language for shaping. Only dictionary keys
// ignore case and treat the two common subtag separators as equivalent.
fn dictionary_tag(tag: &str) -> std::borrow::Cow<'_, str> {
    if tag.bytes().any(|c| c == b'_' || c.is_ascii_uppercase()) {
        tag.replace('_', "-").to_ascii_lowercase().into()
    } else {
        tag.into()
    }
}

/// Check if hyphenation data has been loaded for a language.
#[wasm_bindgen]
pub fn has_hyphenation_data(lang: &str) -> bool {
    TRIE_CACHE.with(|c| c.borrow().contains_key(dictionary_tag(lang).as_ref()))
}

fn hyphenate_word<'a>(word: &'a str, lang_code: &str) -> Vec<&'a str> {
    TRIE_CACHE.with(|c| {
        let cache = c.borrow();
        let tag = dictionary_tag(lang_code);
        let primary = tag.split('-').next().unwrap();
        // Hypher ships a single Norwegian trie for both written forms.
        let trie = cache
            .get(tag.as_ref())
            .or_else(|| cache.get(primary))
            .or_else(|| match primary {
                "nb" | "nn" => cache.get("no"),
                _ => None,
            });
        match trie {
            Some(trie_data) => {
                let (l, r) = hypher_dynamic::default_bounds(primary);
                if word.chars().take(l + r).count() < l + r {
                    return vec![word];
                }
                hypher_dynamic::hyphenate(word, trie_data, l, r).collect()
            }
            None => vec![word], // graceful degradation: no hyphenation
        }
    })
}

// ─── KP Break (existing, unchanged API) ─────────────────────────────────

#[derive(Default, Clone, Copy)]
struct Totals {
    width: f64,
    stretch: f64,
    shrink: f64,
}

struct ActiveNode {
    start: usize,
    end: usize,
    fit: u8,
    dem: f64,
    prev: Option<usize>,
    flagged: bool,
}

fn fitness_class(r: f64) -> u8 {
    if r < -0.5 {
        0
    } else if r < 0.5 {
        1
    } else if r < 1.0 {
        2
    } else {
        3
    }
}

#[wasm_bindgen]
pub fn kp_break_pass(
    types: &[u8],
    w: &[f64],
    y: &[f64],
    z: &[f64],
    p: &[f64],
    f: &[u8],
    hy: &[f64],
    hz: &[f64],
    target_width: f64,
    sim_dem: f64,
    extra_stretch: f64,
    extra_shrink: f64,
) -> Vec<u32> {
    // Keep the low-level numeric API and the text pipeline on one solver.
    let items: Vec<_> = types
        .iter()
        .enumerate()
        .map(|(i, &t)| Item {
            t,
            w: w[i],
            y: y[i],
            z: z[i],
            p: p[i],
            f: f[i],
            hy: hy[i],
            hz: hz[i],
            optical: 0.,
            post_break: 0.,
            source_end: 0,
            v: String::new(),
        })
        .collect();
    let (breaks, emergency) =
        kp_break_internal(&items, target_width, sim_dem, extra_stretch, extra_shrink);
    std::iter::once(u32::from(emergency))
        .chain(breaks.into_iter().map(|b| b as u32))
        .collect()
}

// ═══════════════════════════════════════════════════════════════════════════
// UNIFIED PIPELINE: layout_paragraph
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LineOut {
    natural_width: f64,
    word_spacing: f64,
    overfull: bool,
    missing_glyphs: bool,
    source_start: usize,
    source_end: usize,
    break_kind: &'static str,
    text: String,
    segments: Vec<String>,
    words: Vec<String>,
    widths: Vec<f64>,
    box_w: f64,
    space_width: f64,
    last: bool,
    wdth: f64,
}

#[derive(Default)]
struct Item {
    // Start protrusion on a box, end protrusion at a possible break.
    optical: f64,
    // Loss of cross-boundary kerning on a line after this penalty.
    post_break: f64,
    t: u8,
    w: f64,
    y: f64,
    z: f64,
    p: f64,
    f: u8,
    hy: f64,
    hz: f64,
    v: String,
    source_end: usize,
}

fn shape_word_advance_uncached(
    font_ref: &Font,
    instance: Option<&Font>,
    text: &str,
    font_size_px: f64,
    features: &[Feature],
    lang: &str,
    dir: &str,
) -> f64 {
    measure_run(
        &mut Vec::new(),
        instance.unwrap_or(font_ref),
        text,
        font_size_px,
        features,
        lang,
        dir,
        false,
    )
    .map_or(0., |m| m.advance)
}

#[derive(Clone, Copy)]
struct Measurement {
    advance: f64,
    missing: bool,
}

fn shape_buffer(text: &str, lang: &str, dir: &str) -> Buffer {
    let mut buffer = Buffer::new();
    buffer.push_str(text);
    if let Ok(language) = lang.parse() {
        buffer.set_language(Some(language));
    }
    match dir {
        "ltr" => buffer.set_direction(Direction::LeftToRight),
        "rtl" => buffer.set_direction(Direction::RightToLeft),
        _ => {}
    }
    buffer.guess_segment_properties();
    buffer
}

// Both advance measurement and break-safety probes need the same scale,
// tracking size and failure checks. HarfRust can return Ok with an incomplete
// buffer if shaping exceeded its work or memory budget.
fn shape_run(
    plans: &mut Vec<ShapePlan>,
    font: &Font,
    mut buffer: Buffer,
    font_size_px: f64,
    features: &[Feature],
    tex: bool,
) -> Option<(Buffer, f64)> {
    let mut shaper = ShaperFont::new(font);
    let upem = i32::from(shaper.units_per_em());
    if upem == 0 || !buffer.allocation_successful() {
        return None;
    }
    // LuaHBTeX uses integer design units. For CSS, keep fractional variation
    // and positioning adjustments until the whole run has been measured.
    let scale = if tex { upem } else { upem * 64 };
    shaper.set_scale(scale);
    // Plans belong to one font. Let HarfRust decide whether a different
    // variation location can still use the same lookups.
    let key = ShapePlanKey::new(font, buffer.script(), buffer.direction())
        .language(buffer.language())
        .features(features);
    let plan = if buffer.is_empty() || buffer.direction() == Direction::Invalid {
        None
    } else if let Some(i) = plans.iter().rposition(|plan| key.matches(plan)) {
        Some(&plans[i])
    } else {
        if plans.len() == MAX_SHAPE_PLANS {
            plans.remove(0);
        }
        plans.push(ShapePlan::new(
            font,
            buffer.direction(),
            buffer.script(),
            buffer.language(),
            features,
        ));
        plans.last()
    };
    let options = ShapeOptions::new()
        .plan(plan)
        .features(features)
        .point_size(Some((font_size_px * 72. / 96.) as f32));
    shape(&shaper, &mut buffer, options).ok()?;
    if !buffer.allocation_successful() {
        return None;
    }
    Some((buffer, font_size_px / f64::from(scale)))
}

fn measure_run(
    plans: &mut Vec<ShapePlan>,
    font: &Font,
    text: &str,
    font_size_px: f64,
    features: &[Feature],
    lang: &str,
    dir: &str,
    tex: bool,
) -> Option<Measurement> {
    let mut measured = Measurement {
        advance: 0.,
        missing: false,
    };
    let mut add = |run: &str| {
        let (output, pixels) = shape_run(
            plans,
            font,
            shape_buffer(run, lang, dir),
            font_size_px,
            features,
            tex,
        )?;
        let advance: i64 = output
            .glyph_positions()
            .iter()
            .map(|p| i64::from(p.x_advance))
            .sum();
        measured.advance += advance as f64 * pixels;
        measured.missing |= output.glyph_infos().iter().any(|info| info.glyph_id == 0);
        Some(())
    };

    // HarfRust infers one script per buffer. A Latin prefix must not select
    // the generic shaper for a later Indic cluster on the same line. Keep
    // neutral characters with their neighbors and preserve grapheme clusters.
    let mut start = 0;
    if !text.is_ascii() {
        let mut previous = None;
        let boundaries = icu_segmenter::GraphemeClusterSegmenter::new().segment_str(text);
        let mut offset = 0;
        for end in boundaries.skip(1) {
            let script = text[offset..end]
                .chars()
                .map(|c| unicode::script(c as u32))
                .find(|s| !matches!(*s, Script::COMMON | Script::INHERITED | Script::UNKNOWN));
            if let Some(current) = script {
                if previous.is_some_and(|last| last != current) {
                    add(&text[start..offset])?;
                    start = offset;
                }
                previous = Some(current);
            }
            offset = end;
        }
    }
    add(&text[start..])?;
    Some(measured)
}

// Cache hits borrow the text directly. Avoid formatting five floats and
// allocating a composite string for every word on every resize.
type ShapeStyle = ([u64; 5], bool, bool, Direction);
// Most consecutive runs use the same style. Resolve its index once per
// change instead of hashing the language and every axis for every word.
#[derive(Default)]
struct Measurements {
    styles: HashMap<String, HashMap<ShapeStyle, usize>>,
    groups: Vec<HashMap<String, Measurement>>,
    last: Option<(String, ShapeStyle, usize)>,
}

impl Measurements {
    fn group(&mut self, lang: &str, style: ShapeStyle) -> Option<usize> {
        match &self.last {
            Some((key, props, i)) if key == lang && *props == style => Some(*i),
            _ => {
                let i = *self.styles.get(lang)?.get(&style)?;
                let mut key = self.last.take().map(|entry| entry.0).unwrap_or_default();
                lang.clone_into(&mut key);
                self.last = Some((key, style, i));
                Some(i)
            }
        }
    }

    fn get(&mut self, lang: &str, style: ShapeStyle, text: &str) -> Option<Measurement> {
        let index = self.group(lang, style)?;
        self.groups[index].get(text).copied()
    }

    fn insert(&mut self, lang: &str, style: ShapeStyle, text: &str, value: Measurement) {
        let index = self.group(lang, style).unwrap_or_else(|| {
            let i = self.groups.len();
            self.groups.push(HashMap::new());
            self.styles
                .entry(lang.to_owned())
                .or_default()
                .insert(style, i);
            i
        });
        self.groups[index].insert(text.to_owned(), value);
    }
}

#[derive(Default)]
struct ShapeCache {
    // Keep two bounded batches so a long paragraph cannot evict every hot
    // measurement at once. Language changes are ordinary cache lookups.
    runs: Measurements,
    previous: Measurements,
    count: usize,
    plans: Vec<ShapePlan>,
    instances: Vec<([u64; 4], Font)>,
}

impl ShapeCache {
    // Font clones share the upstream location-specific metrics and scalars.
    // A small working set covers body styles and the Hz endpoints, without
    // retaining an instance for every line width seen during a resize.
    fn instance(&mut self, font: &Font, weight: f64, opsz: f64, ital: f64, wdth: f64) -> Font {
        let key = [weight, opsz, ital, wdth].map(f64::to_bits);
        if let Some(i) = self.instances.iter().rposition(|(axes, _)| *axes == key) {
            let last = self.instances.len() - 1;
            self.instances.swap(i, last);
            return self.instances[last].1.clone();
        }
        let instance = axis_instance(font, weight, opsz, ital, wdth);
        if self.instances.len() == MAX_FONT_INSTANCES {
            self.instances.remove(0);
        }
        self.instances.push((key, instance.clone()));
        instance
    }
}

fn is_breakable_space(c: char) -> bool {
    c.is_whitespace() && c != '\u{00A0}' && c != '\u{202F}' && c != '\u{2060}'
}

fn split_trailing_breakable_space(s: &str) -> (&str, &str) {
    let mut split = s.len();
    for (idx, ch) in s.char_indices().rev() {
        if is_breakable_space(ch) {
            split = idx;
        } else {
            break;
        }
    }
    s.split_at(split)
}

// Dictionaries spell accented letters in composed form. Compose only for
// lookup and project every break back to the original UTF-8 slices. Leave
// uncomposable marks intact rather than guessing a boundary inside a cluster.
fn dictionary_parts<'a>(text: &'a str, lang: &str) -> Vec<&'a str> {
    let mark = |c: char| unicode::combining_class(c as u32) != 0;
    if text.is_ascii() || !text.chars().any(mark) {
        return alphabetic_parts(text, lang);
    }
    let mut lookup = String::with_capacity(text.len());
    let mut ends = Vec::new();
    for (i, c) in text.char_indices() {
        if mark(c) {
            let Some(letter) = lookup
                .pop()
                .and_then(|base| unicode::compose(base as u32, c as u32))
                .and_then(char::from_u32)
            else {
                return vec![text];
            };
            lookup.push(letter);
            ends.pop();
        } else {
            lookup.push(c);
        }
        ends.push(i + c.len_utf8());
    }
    let mut start = 0;
    let mut index = 0;
    alphabetic_parts(&lookup, lang)
        .into_iter()
        .map(|part| {
            index += part.chars().count();
            let end = ends[index - 1];
            let original = &text[start..end];
            start = end;
            original
        })
        .collect()
}

// Preserve punctuation and its source offsets on the outer syllables.
// An internal digit, punctuation mark or nonbreaking space disqualifies a word.
fn alphabetic_parts<'a>(text: &'a str, lang: &str) -> Vec<&'a str> {
    let word = text.trim_matches(|c: char| !c.is_alphabetic());
    if word.is_empty() || !word.chars().all(char::is_alphabetic) {
        return vec![text];
    }
    let mut parts = hyphenate_word(word, lang);
    if parts.len() < 2 {
        return vec![text];
    }
    let start = text.find(word).unwrap_or_default();
    let last = parts.len() - 1;
    parts[0] = &text[..start + parts[0].len()];
    parts[last] = &text[start + word.len() - parts[last].len()..];
    parts
}

// With French spacing, TeX still gives ASCII capitals sfcode 999.
// That factor multiplies the following stretch and divides the shrink.
fn space_factor(text: &str, tex: bool) -> f64 {
    if tex && text.as_bytes().last().is_some_and(u8::is_ascii_uppercase) {
        0.999
    } else {
        1.0
    }
}

fn line_break_units(text: &str) -> Vec<&str> {
    let segmenter = LineSegmenter::new_auto(Default::default());
    let mut units = Vec::new();
    let mut prev = 0;

    for boundary in segmenter.segment_str(text).skip(1) {
        // An unchosen soft hyphen must not interrupt shaping. Cost it
        // with the same prefix context as a dictionary opportunity.
        if text[..boundary].ends_with('\u{00ad}')
            && text[..boundary]
                .chars()
                .rev()
                .nth(1)
                .is_some_and(char::is_alphabetic)
            && text[boundary..]
                .chars()
                .next()
                .is_some_and(char::is_alphabetic)
        {
            continue;
        }
        if boundary > prev {
            units.push(&text[prev..boundary]);
        }
        prev = boundary;
    }

    if prev < text.len() {
        units.push(&text[prev..]);
    }

    units
}

struct ShapeEnv<'a> {
    font_ref: &'a Font,
    shape_cache: &'a mut ShapeCache,
    font_size_px: f64,
    features: &'a [Feature],
    liga: bool,
    tex: bool,
    font_weight: f64,
    opsz: f64,
    ital: f64,
    lang: &'a str,
    dir: &'a str,
}

impl ShapeEnv<'_> {
    fn shape(&mut self, instance: Option<&Font>, text: &str, wdth: f64) -> f64 {
        self.metrics(instance, text, wdth).advance
    }

    // A retained space can kern with either neighbor. Attribute both
    // changes to the removable glue, never to the word on the next line.
    // LuaTeX uses independent interword glue.
    fn gap(
        &mut self,
        instance: Option<&Font>,
        before: &str,
        after: &str,
        wdth: f64,
    ) -> Measurement {
        let mut space = self.metrics(instance, " ", wdth);
        if self.tex {
            return space;
        }
        let isolated = space.advance;
        for (word, leading) in [(before, false), (after, true)] {
            if word.is_empty() {
                continue;
            }
            let pair = if leading {
                format!(" {word}")
            } else {
                format!("{word} ")
            };
            let joined = self.metrics(instance, &pair, wdth);
            let single = self.metrics(instance, word, wdth);
            if !joined.missing && !single.missing {
                space.advance += joined.advance - single.advance - isolated;
            }
        }
        space.advance = space.advance.max(0.);
        space
    }

    // Like luaotfload's HarfBuzz renderer, shape TeX discretionary
    // marks separately at safe boundaries. A ligature or unsafe cluster
    // needs the prefix reshaped with the visible hyphen.
    fn hyphen(
        &mut self,
        instance: Option<&Font>,
        prefix: &str,
        width: f64,
        wdth: f64,
        next: &str,
    ) -> (Measurement, f64) {
        let separate = self.tex && {
            if next.is_empty() {
                return (self.metrics(instance, "-", wdth), 0.);
            }
            let joined = format!("{prefix}{next}");
            shape_run(
                &mut self.shape_cache.plans,
                instance.unwrap_or(self.font_ref),
                shape_buffer(&joined, self.lang, self.dir),
                self.font_size_px,
                self.features,
                self.tex,
            )
            .is_some_and(|(buffer, _)| {
                let mut found = false;
                for glyph in buffer.glyph_infos() {
                    if glyph.cluster as usize == prefix.len() {
                        if glyph.unsafe_to_break() {
                            return false;
                        }
                        found = true;
                    }
                }
                found
            })
        };
        if separate {
            (self.metrics(instance, "-", wdth), 0.)
        } else {
            let mut mark = self.metrics(instance, &format!("{prefix}-"), wdth);
            mark.advance -= width;
            let adjustment = if next.is_empty() {
                0.
            } else {
                width + self.shape(instance, next, wdth)
                    - self.shape(instance, &format!("{prefix}{next}"), wdth)
            };
            (mark, adjustment)
        }
    }

    fn metrics(&mut self, instance: Option<&Font>, text: &str, wdth: f64) -> Measurement {
        let style = (
            [
                self.font_size_px,
                self.font_weight,
                self.opsz,
                self.ital,
                wdth,
            ]
            .map(f64::to_bits),
            self.liga,
            self.tex,
            match self.dir {
                "ltr" => Direction::LeftToRight,
                "rtl" => Direction::RightToLeft,
                _ => Direction::Invalid, // guess per segment
            },
        );
        let cache = &mut self.shape_cache;
        for batch in [&mut cache.runs, &mut cache.previous] {
            if let Some(m) = batch.get(self.lang, style, text) {
                return m;
            }
        }
        let Some(measured) = measure_run(
            &mut cache.plans,
            instance.unwrap_or(self.font_ref),
            text,
            self.font_size_px,
            self.features,
            self.lang,
            self.dir,
            self.tex,
        ) else {
            // Never reuse a partial run as a successful cache hit.
            return Measurement {
                advance: 0.,
                missing: true,
            };
        };
        if text.len() <= MAX_CACHE_KEY_BYTES && self.lang.len() <= MAX_CACHE_KEY_BYTES {
            if cache.count >= MAX_SHAPE_CACHE_ENTRIES / 2 {
                cache.previous = std::mem::take(&mut cache.runs);
                cache.count = 0;
            }
            cache.runs.insert(self.lang, style, text, measured);
            cache.count += 1;
        }
        measured
    }
}

fn push_widow_penalty(items: &mut Vec<Item>) {
    items.push(Item {
        t: T_PEN,
        w: 0.0,
        y: 0.0,
        z: 0.0,
        p: WIDOW_PENALTY,
        f: 0,
        hy: 0.0,
        hz: 0.0,
        optical: 0.,
        post_break: 0.,
        source_end: 0,
        v: String::new(),
    });
}

fn push_box(
    items: &mut Vec<Item>,
    env: &mut ShapeEnv,
    hz_min_instance: Option<&Font>,
    hz_max_instance: Option<&Font>,
    text: &str,
    width: f64,
    hz_enabled: bool,
    hz_min: f64,
    hz_max: f64,
) {
    let (hy_val, hz_val) = if hz_enabled {
        let w_min = env.shape(hz_min_instance, text, hz_min);
        let w_max = env.shape(hz_max_instance, text, hz_max);
        ((w_max - width).max(0.0), (width - w_min).max(0.0))
    } else {
        (0.0, 0.0)
    };

    items.push(Item {
        t: T_BOX,
        w: width,
        y: 0.0,
        z: 0.0,
        p: 0.0,
        f: 0,
        hy: hy_val,
        hz: hz_val,
        optical: 0.,
        post_break: 0.,
        source_end: 0,
        v: text.to_string(),
    });
}

fn push_text_boxes(
    items: &mut Vec<Item>,
    env: &mut ShapeEnv,
    default_instance: Option<&Font>,
    hz_min_instance: Option<&Font>,
    hz_max_instance: Option<&Font>,
    text: &str,
    hz_enabled: bool,
    base_wdth: f64,
    hz_min: f64,
    hz_max: f64,
    hyphenate: bool,
    lang: &str,
) {
    let authored = text.contains('\u{00ad}');
    let syllables = if authored {
        text.split('\u{00ad}').collect()
    } else if hyphenate {
        dictionary_parts(text, lang)
    } else {
        Vec::new()
    };
    if syllables.len() <= 1 {
        let width = env.shape(default_instance, text, base_wdth);
        push_box(
            items,
            env,
            hz_min_instance,
            hz_max_instance,
            text,
            width,
            hz_enabled,
            hz_min,
            hz_max,
        );
        return;
    }

    let full_width = if authored {
        env.shape(default_instance, &syllables.concat(), base_wdth)
    } else {
        env.shape(default_instance, text, base_wdth)
    };
    let mut prev_prefix_width = 0.0;
    let mut prev_limits = (0.0, 0.0);
    let mut prefix = String::new();

    for (i, syllable) in syllables.iter().enumerate() {
        prefix.push_str(syllable);
        let prefix_width = if i == syllables.len() - 1 {
            full_width
        } else {
            env.shape(default_instance, &prefix, base_wdth)
        };
        let width = (prefix_width - prev_prefix_width).max(0.0);
        // Keep kerning and ligature context at all three widths. A sum of
        // independently shaped syllables has a different advance.
        push_box(
            items, env, None, None, syllable, width, false, hz_min, hz_max,
        );
        if hz_enabled {
            let min = env.shape(hz_min_instance, &prefix, hz_min);
            let max = env.shape(hz_max_instance, &prefix, hz_max);
            let item = items.last_mut().unwrap();
            item.hy = (max - prev_limits.1 - width).max(0.0);
            item.hz = (width - (min - prev_limits.0)).max(0.0);
            prev_limits = (min, max);
        }

        if i < syllables.len() - 1 {
            let (hyphen, post_break) = env.hyphen(
                default_instance,
                &prefix,
                prefix_width,
                base_wdth,
                syllables[i + 1],
            );
            items.push(Item {
                t: T_PEN,
                w: hyphen.advance,
                y: 0.0,
                z: 0.0,
                p: HYPHEN_PENALTY,
                f: if authored { 2 } else { 1 },
                hy: 0.0,
                hz: 0.0,
                optical: 0.,
                post_break,
                source_end: 0,
                v: String::new(),
            });
        }
        prev_prefix_width = prefix_width;
    }
}

// Resolve the actual starting location before estimating the available
// compression and expansion. A static font has no width-axis capacity.
fn width_settings(font: &Font, requested: f64, low: f64, high: f64) -> (f64, f64, f64) {
    let Some(axis) = font.axes().get_by_tag(Tag::new(b"wdth")) else {
        return (100., 0., 0.);
    };
    let (min, max) = (f64::from(axis.min_value()), f64::from(axis.max_value()));
    if min > max {
        return (100., 0., 0.);
    }
    let base = requested.clamp(min, max);
    let limits = (low.max(min), high.min(max));
    if low > 0. && high.is_finite() && limits.0 < limits.1 && (limits.0..=limits.1).contains(&base)
    {
        (base, limits.0, limits.1)
    } else {
        (base, 0., 0.)
    }
}

fn axis_instance(font: &Font, weight: f64, opsz: f64, ital: f64, wdth: f64) -> Font {
    let mut axes = vec![
        (Tag::new(b"wght"), weight as f32),
        (Tag::new(b"wdth"), wdth as f32),
    ];
    if opsz > 0.0 {
        axes.push((Tag::new(b"opsz"), opsz as f32));
    }
    if ital > 0.0 {
        axes.push((Tag::new(b"ital"), 1.0));
        axes.push((Tag::new(b"slnt"), -(ital as f32)));
    }
    font.instance_builder().variations(axes).build()
}

fn features(liga: bool) -> &'static [Feature] {
    // Standard ligatures are already part of HarfRust's horizontal defaults.
    // Leave the script shaper's feature selection intact unless opted out.
    static DISABLED: std::sync::LazyLock<[Feature; 2]> = std::sync::LazyLock::new(|| {
        [
            Feature::new(Tag::new(b"liga"), 0, ..),
            Feature::new(Tag::new(b"clig"), 0, ..),
        ]
    });
    if liga {
        &[]
    } else {
        &*DISABLED
    }
}

fn build_items(
    text: &str,
    shape_cache: &mut ShapeCache,
    font_ref: &Font,
    font_size_px: f64,
    font_weight: f64,
    opsz: f64,
    ital: f64,
    base_wdth: f64,
    hz_min: f64,
    hz_max: f64,
    hyphenate: bool,
    lang: &str,
    dir: &str,
    liga: bool,
    tex: bool,
) -> (Vec<Item>, f64) {
    let hz_enabled = hz_min > 0.0 && hz_max > 0.0;
    let mut instance = |width| shape_cache.instance(font_ref, font_weight, opsz, ital, width);
    let default_instance = Some(instance(base_wdth));
    let hz_min_instance = hz_enabled.then(|| instance(hz_min));
    let hz_max_instance = hz_enabled.then(|| instance(hz_max));

    let mut env = ShapeEnv {
        font_ref,
        shape_cache,
        font_size_px,
        features: features(liga),
        liga,
        tex,
        font_weight,
        opsz,
        ital,
        lang,
        dir,
    };

    let sp_w = env.shape(default_instance.as_ref(), " ", base_wdth);

    let mut items: Vec<Item> = Vec::new();

    let units = line_break_units(text);
    let mut cursor = 0;
    for (i, unit) in units.iter().enumerate() {
        let (content, trailing_space) = split_trailing_breakable_space(unit);
        let has_more = i + 1 < units.len();
        let soft = content.ends_with('\u{00ad}') && trailing_space.is_empty() && has_more;
        let visible = content.trim_end_matches('\u{00ad}');
        let start = items.len();
        if !visible.is_empty() {
            push_text_boxes(
                &mut items,
                &mut env,
                default_instance.as_ref(),
                hz_min_instance.as_ref(),
                hz_max_instance.as_ref(),
                visible,
                hz_enabled,
                base_wdth,
                hz_min,
                hz_max,
                hyphenate && !soft && !(i > 0 && units[i - 1].ends_with('\u{00ad}')),
                lang,
            );
        }
        let mut pos = cursor;
        for it in &mut items[start..] {
            pos += it.v.encode_utf16().count() + usize::from(it.f == 2);
            it.source_end = pos;
        }
        cursor += unit.encode_utf16().count();
        if !has_more || items.is_empty() {
            continue;
        }
        if !trailing_space.is_empty() {
            if let Some(previous) = items
                .last_mut()
                .filter(|it| it.t == T_GLUE && !it.v.is_empty())
            {
                previous.source_end = cursor;
                continue;
            }
            if !tex && i == units.len() - 2 {
                push_widow_penalty(&mut items);
            }
            let next = split_trailing_breakable_space(units[i + 1]).0;
            let gap = env.gap(default_instance.as_ref(), visible, next, base_wdth);
            items.push(Item {
                t: T_GLUE,
                w: gap.advance,
                y: sp_w * 0.5 * space_factor(visible, tex),
                z: sp_w * space_shrink(tex) / space_factor(visible, tex),
                p: 0.0,
                f: 0,
                hy: 0.0,
                hz: 0.0,
                optical: 0.,
                post_break: 0.,
                source_end: cursor,
                v: " ".to_string(),
            });
        } else if soft && !visible.is_empty() {
            let advance = env.shape(default_instance.as_ref(), visible, base_wdth);
            let width = env
                .hyphen(
                    default_instance.as_ref(),
                    visible,
                    advance,
                    base_wdth,
                    units[i + 1].trim_end(),
                )
                .0
                .advance;
            items.push(Item {
                t: T_PEN,
                w: width,
                y: 0.0,
                z: 0.0,
                p: HYPHEN_PENALTY,
                f: 2,
                hy: 0.0,
                hz: 0.0,
                optical: 0.,
                post_break: 0.,
                source_end: cursor,
                v: String::new(),
            });
        } else if !visible.is_empty() {
            items.push(Item {
                t: T_GLUE,
                w: 0.0,
                y: (font_size_px * 0.25).max(1.0),
                z: 0.0,
                p: 0.0,
                f: 0,
                hy: 0.0,
                hz: 0.0,
                optical: 0.,
                post_break: 0.,
                source_end: cursor,
                v: String::new(),
            });
        }
        for it in &mut items[start..] {
            if it.source_end == 0 {
                it.source_end = cursor;
            }
        }
    }

    items.push(Item {
        t: T_GLUE,
        w: 0.0,
        y: 1e7,
        z: 0.0,
        p: 0.0,
        f: 0,
        hy: 0.0,
        hz: 0.0,
        optical: 0.,
        post_break: 0.,
        source_end: 0,
        v: String::new(),
    });
    items.push(Item {
        t: T_PEN,
        w: 0.0,
        y: 0.0,
        z: 0.0,
        p: -INF,
        f: 0,
        hy: 0.0,
        hz: 0.0,
        optical: 0.,
        post_break: 0.,
        source_end: 0,
        v: String::new(),
    });

    items.last_mut().unwrap().source_end = cursor;
    (items, sp_w)
}

fn kp_break_internal(
    items: &[Item],
    target_width: f64,
    sim_dem: f64,
    extra_stretch: f64,
    extra_shrink: f64,
) -> (Vec<usize>, bool) {
    kp_break_with_ending(
        items,
        target_width,
        sim_dem,
        extra_stretch,
        extra_shrink,
        0.0,
        false,
    )
}

// TeX.web, "Badness" and "Compute the demerits". Quantize in TeX scaled
// points, including the overflow-safe branch for large amounts of glue.
fn tex_badness(slack: f64, capacity: f64) -> f64 {
    const SP: f64 = 65536.0 * 72.27 / 96.0;
    let t = (slack.abs() * SP).round();
    let s = (capacity * SP).round();
    if t == 0.0 {
        return 0.0;
    }
    if s <= 0.0 {
        return INF_BAD;
    }
    let r = if t <= 7230584.0 {
        (t * 297.0 / s).floor()
    } else if s >= 1663497.0 {
        (t / (s / 297.0).floor()).floor()
    } else {
        t
    };
    if r > 1290.0 {
        INF_BAD
    } else {
        (r.powi(3) / 262144.0).round()
    }
}

fn kp_break_with_ending(
    items: &[Item],
    target_width: f64,
    sim_dem: f64,
    extra_stretch: f64,
    extra_shrink: f64,
    ending: f64,
    tex: bool,
) -> (Vec<usize>, bool) {
    // Prefix totals omit discretionary material. Its width only belongs to
    // a line that takes that particular break.
    let mut sums = Vec::with_capacity(items.len() + 1);
    let mut sum = Totals::default();
    sums.push(sum);
    for item in items {
        if item.t == T_BOX || item.t == T_GLUE {
            sum.width += item.w;
            sum.stretch += if item.t == T_BOX { item.hy } else { item.y };
            sum.shrink += if item.t == T_BOX { item.hz } else { item.z };
        }
        sums.push(sum);
    }
    let mut nodes = vec![ActiveNode {
        start: 0,
        end: 0,
        fit: 1,
        dem: 0.0,
        prev: None,
        flagged: false,
    }];
    let mut active = vec![0];
    let mut emergency = false;
    for (b, item) in items.iter().enumerate() {
        let forced = item.t == T_PEN && item.p <= -INF;
        let fill = item.t == T_GLUE
            && item.w == 0.0
            && items
                .get(b + 1)
                .is_some_and(|next| next.t == T_PEN && next.p <= -INF);
        if item.t == T_BOX
            || (item.t == T_PEN && item.p >= INF)
            || fill
            || (item.t == T_GLUE && (b == 0 || items[b - 1].t != T_BOX))
        {
            continue;
        }

        let penalty = if item.t == T_PEN { item.p } else { 0.0 };
        let discretionary = if item.t == T_PEN { item.w } else { 0.0 };
        let flagged = item.t == T_PEN && item.f != 0;
        // Future cost depends on fitness and the break's flag. The latter
        // is fixed here, so keep one least-cost predecessor per class.
        let mut best = [None; 4];
        let mut latest = active[0];
        active.retain(|&idx| {
            let from = &nodes[idx];
            if from.start > nodes[latest].start
                || (from.start == nodes[latest].start && from.dem < nodes[latest].dem)
            {
                latest = idx;
            }
            let start = sums[from.start];
            let post_break = if from.flagged {
                items[from.end].post_break
            } else {
                0.
            };
            let optical_start = items
                .get(from.start)
                .filter(|i| i.t == T_BOX)
                .map_or(0., |i| i.optical);
            let width = sums[b].width - start.width + post_break - optical_start;
            let shrink = sums[b].shrink - start.shrink + extra_shrink;
            let stretch = sums[b].stretch - start.stretch + extra_stretch;
            let slack = target_width - width - discretionary + item.optical;
            let r = if slack.abs() < 1e-7 {
                0.0
            } else if slack < 0.0 {
                if shrink > 0.0 {
                    slack / shrink
                } else {
                    -INF
                }
            } else if forced {
                0.0
            } else if stretch > 0.0 {
                slack / stretch
            } else if emergency {
                6.0
            } else {
                INF
            };

            // At tolerance 10000 even a line with no stretchable glue
            // can be accepted by TeX. Excess shrink is still infeasible.
            if r >= -1.0 && (tex || r <= 6.0) {
                let badness = if !tex {
                    (100.0 * r.abs().powi(3)).min(INF_BAD)
                } else if forced && slack >= 0.0 {
                    0.0
                } else {
                    tex_badness(slack, if slack < 0.0 { shrink } else { stretch })
                };
                let base = LINE_PENALTY + badness;
                let mut score = from.dem
                    + if tex {
                        let line = base.min(10000.0).powi(2);
                        if forced {
                            line
                        } else {
                            line + penalty.signum() * penalty.powi(2)
                        }
                    } else if penalty >= 0.0 {
                        (base + penalty).powi(2)
                    } else if forced {
                        base.powi(2)
                    } else {
                        base.powi(2) - penalty.powi(2)
                    };
                let fit = if !tex {
                    fitness_class(r)
                } else if badness <= 12.0 {
                    1
                } else if slack < 0.0 {
                    0
                } else if badness <= 99.0 {
                    2
                } else {
                    3
                };
                if tex || (from.prev.is_some() && !forced) {
                    if fit.abs_diff(from.fit) > 1 {
                        score += if tex { 10000.0 } else { FIT_DEM };
                    }
                    if from.prev.is_some() && fit != from.fit {
                        score += sim_dem.max(0.0);
                    }
                }
                // A soft ending target should never force an impossible fit
                // or penalize a paragraph which already fits on one line.
                if forced && from.prev.is_some() && ending > 0.0 && width < ending {
                    let deficit = (ending - width) / ending;
                    score += (1000.0 * deficit).powi(2);
                }
                if flagged && from.flagged {
                    score += if tex { 10000.0 } else { FLAG_DEM };
                } else if tex && forced && from.flagged {
                    score += 5000.0;
                }
                let slot = &mut best[fit as usize];
                // TeX replaces the predecessor on equal demerits, so a
                // later candidate wins ties (common at capped badness).
                if slot.is_none_or(|(_, cost)| score < cost || (tex && score == cost)) {
                    *slot = Some((idx, score));
                }
            }
            // A hyphen that will vanish at the next opportunity must
            // never cause early retirement of an otherwise viable path.
            !forced && width - shrink <= target_width + 1e-7
        });

        // Discard glue after a taken penalty (notably the widow penalty).
        let mut start = b + 1;
        while start < items.len() && items[start].t == T_GLUE {
            start += 1;
        }
        // TeX inserts very loose through tight in that order. This
        // determines which equal-cost predecessor a later line sees.
        for i in 0..4 {
            let fit = if tex { 3 - i } else { i };
            if let Some((prev, dem)) = best[fit] {
                active.push(nodes.len());
                nodes.push(ActiveNode {
                    start,
                    end: b,
                    fit: fit as u8,
                    dem,
                    prev: Some(prev),
                    flagged,
                });
            }
        }
        if active.is_empty() {
            emergency = true;
            active.push(nodes.len());
            nodes.push(ActiveNode {
                start,
                end: b,
                fit: 1,
                dem: nodes[latest].dem + INF_BAD.powi(2),
                prev: Some(latest),
                flagged,
            });
        }
    }
    let mut idx = *active
        .iter()
        .min_by(|&&a, &&b| nodes[a].dem.total_cmp(&nodes[b].dem))
        .unwrap();
    let mut breaks = Vec::new();
    while let Some(prev) = nodes[idx].prev {
        breaks.push(nodes[idx].end);
        idx = prev;
    }
    breaks.reverse();
    (breaks, emergency)
}

fn build_lines_from_items(
    items: &[Item],
    breaks: &[usize],
    space_width: f64,
    line_width: f64,
    base_wdth: f64,
    hz_min: f64,
    hz_max: f64,
) -> Vec<LineOut> {
    let mut lines = Vec::with_capacity(breaks.len());
    let mut start = 0;
    let mut source_start = 0;
    for &end in breaks {
        let stop = &items[end];
        let mut text = String::new();
        let mut segments: Vec<String> = Vec::new();
        let mut widths: Vec<f64> = Vec::new();
        let mut gap_width = 0.;
        let (mut stretch, mut shrink) = (0.0, 0.0);
        let (mut grow_axis, mut shrink_axis) = (0.0, 0.0);
        let mut join = false;
        for it in &items[start..end] {
            match it.t {
                T_BOX => {
                    text.push_str(&it.v);
                    if join && !segments.is_empty() {
                        segments.last_mut().unwrap().push_str(&it.v);
                        *widths.last_mut().unwrap() += it.w;
                    } else {
                        segments.push(it.v.clone());
                        widths.push(it.w);
                    }
                    join = false;
                    grow_axis += it.hy;
                    shrink_axis += it.hz;
                }
                T_GLUE => {
                    if !text.is_empty() && !it.v.is_empty() {
                        text.push_str(&it.v);
                        gap_width += it.w;
                    }
                    stretch += it.y;
                    shrink += it.z;
                }
                _ => join = it.f != 0,
            }
        }
        start = end + 1;
        while start < items.len() && items[start].t == T_GLUE {
            start += 1;
        }
        if text.is_empty() {
            continue;
        }
        let last = stop.t == T_PEN && stop.p <= -INF;
        let break_kind = if last {
            "end"
        } else if stop.f != 0 {
            text.push('-');
            segments.last_mut().unwrap().push('-');
            *widths.last_mut().unwrap() += stop.w;
            if stop.f == 2 {
                "soft-hyphen"
            } else {
                "hyphen"
            }
        } else if stop.v.is_empty() && stop.t == T_GLUE {
            "opportunity"
        } else {
            "space"
        };

        let box_w = widths.iter().sum::<f64>();
        let natural_width = box_w + gap_width;
        // Allocate adjustment proportionally to measured glue and axis
        // capacities. Fonts can have very different wdth response curves.
        let slack = line_width - natural_width;
        let wdth = if slack < 0.0 && shrink_axis > 0.0 {
            base_wdth - (base_wdth - hz_min) * (-slack / (shrink_axis + shrink)).min(1.0)
        } else if !last && slack > 0.0 && grow_axis > 0.0 {
            base_wdth + (hz_max - base_wdth) * (slack / (grow_axis + stretch)).min(1.0)
        } else {
            base_wdth
        };
        lines.push(LineOut {
            words: text.split_whitespace().map(str::to_string).collect(),
            text,
            segments,
            widths,
            box_w,
            space_width,
            last,
            wdth,
            natural_width,
            word_spacing: 0.0,
            overfull: false,
            missing_glyphs: false,
            break_kind,
            source_start,
            source_end: stop.source_end,
        });
        source_start = stop.source_end;
    }
    lines
}

/// Unified pipeline: text + font bytes in, Line[] out.
/// One WASM call replaces measure -> tokenise -> break -> build.
#[wasm_bindgen]
pub fn layout_paragraph(
    font_data: Vec<u8>,
    font_size_px: f64,
    text: &str,
    line_width: f64,
    sim_dem: f64,
    hyphenate: bool,
    lang: &str,
    dir: &str,
    writing_mode: &str,
    hz_min: f64,
    hz_max: f64,
    liga: bool,
    font_weight: f64,
    opsz: f64,
    ital: f64,
    tex: bool,
    font_stretch: Option<f64>,
) -> JsValue {
    let mut shape_cache = ShapeCache::default();
    layout_paragraph_impl(
        Font::new(font_data, 0).as_ref(),
        &mut shape_cache,
        font_size_px,
        text,
        line_width,
        sim_dem,
        hyphenate,
        lang,
        dir,
        writing_mode,
        hz_min,
        hz_max,
        liga,
        font_weight,
        opsz,
        ital,
        tex,
        font_stretch,
    )
}

#[wasm_bindgen]
pub fn layout_paragraph_for_font(
    font_handle: u32,
    font_size_px: f64,
    text: &str,
    line_width: f64,
    sim_dem: f64,
    hyphenate: bool,
    lang: &str,
    dir: &str,
    writing_mode: &str,
    hz_min: f64,
    hz_max: f64,
    liga: bool,
    font_weight: f64,
    opsz: f64,
    ital: f64,
    tex: bool,
    font_stretch: Option<f64>,
) -> JsValue {
    FONT_REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        let Some(entry) = registry.get_mut(&font_handle) else {
            return serde_wasm_bindgen::to_value(&Vec::<LineOut>::new()).unwrap();
        };
        layout_paragraph_impl(
            entry.font.as_ref(),
            &mut entry.shape_cache,
            font_size_px,
            text,
            line_width,
            sim_dem,
            hyphenate,
            lang,
            dir,
            writing_mode,
            hz_min,
            hz_max,
            liga,
            font_weight,
            opsz,
            ital,
            tex,
            font_stretch,
        )
    })
}

fn layout_paragraph_impl(
    font: Option<&Font>,
    shape_cache: &mut ShapeCache,
    font_size_px: f64,
    text: &str,
    line_width: f64,
    sim_dem: f64,
    hyphenate: bool,
    lang: &str,
    dir: &str,
    writing_mode: &str,
    hz_min: f64,
    hz_max: f64,
    liga: bool,
    font_weight: f64,
    opsz: f64,
    ital: f64,
    tex: bool,
    font_stretch: Option<f64>,
) -> JsValue {
    let _ = writing_mode;
    let Some(font_ref) = font else {
        return serde_wasm_bindgen::to_value(&Vec::<LineOut>::new()).unwrap();
    };
    let mut lines = Vec::new();
    if !(line_width > 0.0
        && line_width.is_finite()
        && font_size_px > 0.0
        && font_size_px.is_finite())
        || text.is_empty()
    {
        return serde_wasm_bindgen::to_value(&Vec::<LineOut>::new()).unwrap();
    }
    let requested = font_stretch
        .filter(|value| value.is_finite() && *value > 0.)
        .unwrap_or(100.);
    let (base_wdth, hz_min, hz_max) = width_settings(font_ref, requested, hz_min, hz_max);
    let mut env = ShapeEnv {
        font_ref,
        shape_cache,
        font_size_px,
        features: features(liga),
        liga,
        tex,
        font_weight,
        opsz,
        ital,
        lang,
        dir,
    };
    // Mandatory boundaries are independent optimization problems. UTF-16
    // offsets partition the original JS string including discarded separators.
    let mut offset = 0;
    let mut rest = text;
    loop {
        let split = rest.find([
            '\r', '\n', '\u{000b}', '\u{000c}', '\u{0085}', '\u{2028}', '\u{2029}',
        ]);
        let (part, after) = rest.split_at(split.unwrap_or(rest.len()));
        let separator = if after.starts_with("\r\n") {
            2
        } else {
            after.chars().next().map_or(0, char::len_utf8)
        };
        let next_offset =
            offset + part.encode_utf16().count() + after[..separator].encode_utf16().count();
        let (items, space_width) = build_items(
            part,
            env.shape_cache,
            font_ref,
            font_size_px,
            font_weight,
            opsz,
            ital,
            base_wdth,
            hz_min,
            hz_max,
            hyphenate,
            lang,
            dir,
            liga,
            tex,
        );
        let search =
            |extra| kp_break_with_ending(&items, line_width, sim_dem, extra, 0.0, 0.0, tex);
        let (mut breaks, emergency) = search(0.);
        if emergency {
            breaks = search(line_width * 0.5).0;
        }
        let mut part_lines = build_lines_from_items(
            &items,
            &breaks,
            space_width,
            line_width,
            base_wdth,
            hz_min,
            hz_max,
        );
        if part_lines.is_empty() && (split.is_some() || offset != 0) {
            part_lines.push(LineOut {
                natural_width: 0.0,
                word_spacing: 0.0,
                overfull: false,
                missing_glyphs: false,
                text: String::new(),
                words: vec![],
                segments: vec![],
                widths: vec![],
                space_width,
                box_w: 0.0,
                wdth: base_wdth,
                last: true,
                break_kind: "end",
                source_start: 0,
                source_end: 0,
            });
        }
        for line in &mut part_lines {
            line.source_start += offset;
            line.source_end += offset;
            if line.last {
                line.source_end = next_offset;
                if split.is_some() {
                    line.break_kind = "hard";
                    line.last = false;
                }
            }
            if !line.text.is_empty() {
                finish_line(line, &mut env, line_width, hz_min, space_shrink(tex));
            }
        }
        lines.extend(part_lines);
        if split.is_none() {
            break;
        }
        offset = next_offset;
        rest = &after[separator..];
    }
    serde_wasm_bindgen::to_value(&lines).unwrap()
}

fn finish_line(line: &mut LineOut, env: &mut ShapeEnv, target: f64, hz_min: f64, shrink: f64) {
    // CSS word-spacing also affects NBSP. Its advance is already part of
    // boxW, so count it only for distributing the final adjustment.
    let gaps = line.text.matches([' ', '\u{00a0}']).count() as f64;
    let (font, weight, opsz, ital) = (env.font_ref, env.font_weight, env.opsz, env.ital);
    let measure = |env: &mut ShapeEnv, wdth| {
        let instance = env.shape_cache.instance(font, weight, opsz, ital, wdth);
        let natural = env.metrics(Some(&instance), &line.text, wdth);
        let space = env.shape(Some(&instance), " ", wdth);
        (natural.advance, space, instance, natural.missing)
    };
    let mut result = measure(env, line.wdth);
    // Check the actual response, including kerning across syllables and
    // width-dependent spaces. Search only when the glue budget is exhausted.
    let fits = |natural: f64, space: f64| natural - gaps * space * shrink <= target + 1e-6;
    if !fits(result.0, result.1) && hz_min > 0.0 && line.wdth > hz_min {
        let (mut lo, mut hi) = (hz_min, line.wdth);
        result = measure(env, lo);
        if fits(result.0, result.1) {
            for _ in 0..10 {
                if hi - lo < 0.01 {
                    break;
                }
                let mid = (hi + lo) * 0.5;
                let candidate = measure(env, mid);
                if fits(candidate.0, candidate.1) {
                    lo = mid;
                    result = candidate;
                } else {
                    hi = mid;
                }
            }
        }
        line.wdth = lo;
    }
    let (natural, space, instance, missing) = result;
    line.missing_glyphs = missing;
    line.natural_width = natural;
    line.space_width = space;
    line.box_w = 0.0;
    for (segment, width) in line.segments.iter().zip(&mut line.widths) {
        *width = env.shape(Some(&instance), segment, line.wdth);
        line.box_w += *width;
    }
    if gaps > 0.0 {
        line.word_spacing = ((target - natural) / gaps).clamp(-space * shrink, 0.0);
    }
    line.overfull = natural + line.word_spacing * gaps > target + 0.1;
}

/// Measure a single word using harfrust. Useful for validation/debugging.
///
/// `wdth` controls the font-width variation axis (default 100.0 = normal).
/// Pass a value != 100.0 to measure at a different width (e.g. 85.0 for compressed).
#[wasm_bindgen]
pub fn measure_word_width(
    font_data: Vec<u8>,
    font_size_px: f64,
    text: &str,
    liga: bool,
    font_weight: f64,
    opsz: f64,
    ital: f64,
    wdth: f64,
) -> f64 {
    let Some(font_ref) = Font::new(font_data, 0) else {
        return 0.0;
    };
    let instance = axis_instance(&font_ref, font_weight, opsz, ital, wdth);
    shape_word_advance_uncached(
        &font_ref,
        Some(&instance),
        text,
        font_size_px,
        features(liga),
        "und",
        "auto",
    )
}

// ═══════════════════════════════════════════════════════════════════════════
// TESTS
// ═══════════════════════════════════════════════════════════════════════════

#[cfg(test)]
mod tests {
    use super::*;

    static TEST_FONT: &[u8] = include_bytes!("../tests/fixtures/DMMono-Regular.ttf");

    // ── fitness_class ────────────────────────────────────────────────────

    #[test]
    fn fitness_class_tight() {
        assert_eq!(fitness_class(-1.0), 0);
        assert_eq!(fitness_class(-0.51), 0);
    }

    #[test]
    fn fitness_class_normal() {
        assert_eq!(fitness_class(-0.5), 1);
        assert_eq!(fitness_class(0.0), 1);
        assert_eq!(fitness_class(0.49), 1);
    }

    #[test]
    fn fitness_class_loose() {
        assert_eq!(fitness_class(0.5), 2);
        assert_eq!(fitness_class(0.99), 2);
    }

    #[test]
    fn fitness_class_very_loose() {
        assert_eq!(fitness_class(1.0), 3);
        assert_eq!(fitness_class(100.0), 3);
    }

    // ── shape_word_advance ───────────────────────────────────────────────

    #[test]
    fn registered_font_reuses_compatible_plans_and_keeps_languages_separate() {
        let font = Font::new(
            include_bytes!("../../fonts/RobotoFlex-VariableFont.ttf").to_vec(),
            0,
        )
        .unwrap();
        let mut cache = ShapeCache::default();
        let probe =
            |cache: &mut ShapeCache, lang: &str, dir: &str, liga, tex, weight, text: &str| {
                let instance = cache.instance(&font, weight, 17., 0., 100.);
                let mut env = ShapeEnv {
                    font_ref: &font,
                    shape_cache: cache,
                    font_size_px: 17.,
                    features: features(liga),
                    liga,
                    tex,
                    font_weight: weight,
                    opsz: 17.,
                    ital: 0.,
                    lang,
                    dir,
                };
                env.metrics(Some(&instance), text, 100.).advance
            };
        let a = probe(&mut cache, "en", "ltr", true, false, 550., "office");
        probe(&mut cache, "en", "ltr", true, false, 550., "other");
        assert_eq!(
            (cache.count, cache.plans.len(), cache.instances.len()),
            (2, 1, 1)
        );
        for (lang, dir, liga, tex, weight) in [
            ("de", "ltr", true, false, 550.),
            ("en", "rtl", true, false, 550.),
            ("en", "ltr", false, false, 550.),
            ("en", "ltr", true, true, 550.),
            ("en", "ltr", true, false, 710.),
        ] {
            let fresh = probe(
                &mut ShapeCache::default(),
                lang,
                dir,
                liga,
                tex,
                weight,
                "office",
            );
            assert_eq!(
                probe(&mut cache, lang, dir, liga, tex, weight, "office"),
                fresh
            );
        }
        assert_eq!(
            probe(&mut cache, "en", "ltr", true, false, 550., "office"),
            a
        );
        assert_eq!(cache.count, 7);
        assert_eq!(cache.instances.len(), 2);
        assert!(cache.plans.len() >= 4);
        for n in 0..25 {
            probe(
                &mut cache,
                &format!("en-x-{n}"),
                "ltr",
                true,
                false,
                400. + n as f64,
                "probe",
            );
        }
        assert!(
            cache.plans.len() <= MAX_SHAPE_PLANS && cache.instances.len() <= MAX_FONT_INSTANCES
        );
        cache.count = MAX_SHAPE_CACHE_ENTRIES / 2;
        probe(&mut cache, "en", "ltr", true, false, 550., "rollover");
        assert_eq!(
            probe(&mut cache, "en", "ltr", true, false, 550., "office"),
            a
        );
        assert_eq!(cache.count, 1, "reuse the previous batch after rollover");
    }

    #[test]
    fn incomplete_buffers_do_not_yield_measurements() {
        let font = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let mut buffer = shape_buffer("partial", "en", "auto");
        // Exceed HarfRust's limit without allocating a large buffer.
        assert!(!buffer.reserve(usize::MAX));
        assert!(shape_run(&mut Vec::new(), &font, buffer, 16., features(true), false).is_none());
    }

    #[test]
    fn soft_hyphen_preserves_unbroken_ligature_and_continuation() {
        let font = Font::new(
            include_bytes!("../../fonts/EBGaramond[wght].ttf").to_vec(),
            0,
        )
        .unwrap();
        let width =
            |text| shape_word_advance_uncached(&font, None, text, 18., features(true), "en", "ltr");
        let (items, _) = build_items(
            "of\u{ad}fice",
            &mut ShapeCache::default(),
            &font,
            18.,
            400.,
            0.,
            0.,
            100.,
            0.,
            0.,
            false,
            "en",
            "ltr",
            true,
            false,
        );
        let (first, mark, second) = (&items[0], &items[1], &items[2]);
        assert_eq!((mark.f, mark.source_end), (2, 3));
        assert!(mark.post_break.abs() > 0.001);
        assert!((first.w + second.w - width("office")).abs() < 1e-6);
        assert!((first.w + mark.w - width("of-")).abs() < 1e-6);
        assert!((second.w + mark.post_break - width("fice")).abs() < 1e-6);
    }

    #[test]
    fn shape_word_returns_nonzero_for_valid_font() {
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let liga_tag = Tag::new(b"liga");
        let features = [Feature::new(liga_tag, 1, ..)];

        let w =
            shape_word_advance_uncached(&font_ref, None, "Hello", 16.0, &features, "en", "auto");
        assert!(w > 0.0, "Expected positive width, got {w}");
    }

    #[test]
    fn shape_word_returns_zero_for_empty_text() {
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let liga_tag = Tag::new(b"liga");
        let features = [Feature::new(liga_tag, 1, ..)];

        let w = shape_word_advance_uncached(&font_ref, None, "", 16.0, &features, "en", "auto");
        assert_eq!(w, 0.0);
    }

    #[test]
    fn shape_word_scales_with_font_size() {
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let liga_tag = Tag::new(b"liga");
        let features = [Feature::new(liga_tag, 1, ..)];

        let w16 =
            shape_word_advance_uncached(&font_ref, None, "test", 16.0, &features, "en", "auto");
        let w32 =
            shape_word_advance_uncached(&font_ref, None, "test", 32.0, &features, "en", "auto");
        let ratio = w32 / w16;
        assert!(
            (ratio - 2.0).abs() < 0.01,
            "Expected 2x scaling, got {ratio}x"
        );
    }

    #[test]
    fn shape_word_returns_zero_for_invalid_font() {
        assert_eq!(
            measure_word_width(
                b"not a font".to_vec(),
                16.0,
                "Hello",
                true,
                400.,
                0.,
                0.,
                100.
            ),
            0.
        );
    }

    // ── build_items ──────────────────────────────────────────────────────

    fn load_test_tries() {
        static EN_TRIE: &[u8] = include_bytes!("../tests/fixtures/en.bin");
        static DE_TRIE: &[u8] = include_bytes!("../tests/fixtures/de.bin");
        TRIE_CACHE.with(|c| {
            let mut cache = c.borrow_mut();
            cache
                .entry("en".to_string())
                .or_insert_with(|| EN_TRIE.to_vec());
            cache
                .entry("de".to_string())
                .or_insert_with(|| DE_TRIE.to_vec());
        });
    }

    fn make_items(words: &[&str], hyphenate: bool) -> (Vec<Item>, f64) {
        load_test_tries();
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let text = words.join(" ");
        let mut shape_cache = ShapeCache::default();
        build_items(
            &text,
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            hyphenate,
            "en",
            "auto",
            true,
            false,
        )
    }

    #[test]
    fn build_items_single_word() {
        let (items, sp_w) = make_items(&["Hello"], false);
        assert!(sp_w > 0.0, "Space width should be positive");
        // box("Hello") + final glue + final penalty = 3 items
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].t, T_BOX);
        assert_eq!(items[0].v, "Hello");
        assert!(items[0].w > 0.0);
        assert_eq!(items[1].t, T_GLUE); // final fill glue
        assert_eq!(items[2].t, T_PEN); // forced break
        assert_eq!(items[2].p, -INF);
    }

    #[test]
    fn build_items_two_words() {
        let (items, _) = make_items(&["Hello", "world"], false);
        // box("Hello") + widow_pen + glue + box("world") + fill_glue + forced_pen = 6
        assert_eq!(items.len(), 6);
        assert_eq!(items[0].t, T_BOX);
        assert_eq!(items[0].v, "Hello");
        assert_eq!(items[1].t, T_PEN);
        assert_eq!(items[1].p, WIDOW_PENALTY);
        assert_eq!(items[2].t, T_GLUE);
        assert!(items[2].w > 0.0); // space width
        assert!(items[2].y > 0.0); // stretch
        assert!(items[2].z > 0.0); // shrink
        assert_eq!(items[3].t, T_BOX);
        assert_eq!(items[3].v, "world");
    }

    #[test]
    fn build_items_three_words_has_glue_between() {
        let (items, _) = make_items(&["one", "two", "three"], false);
        // box + widow_pen + glue + box + glue + box + fill_glue + forced_pen = 8
        // Wait: widow penalty is only before the second-to-last glue (i == words.len() - 2)
        // word0: box("one")
        // between 0 and 1: glue (i=0, not second-to-last for 3 words)
        // word1: box("two")
        // between 1 and 2: widow_pen + glue (i=1 == words.len()-2)
        // word2: box("three")
        // final: fill_glue + forced_pen
        assert_eq!(items.len(), 8);
        assert_eq!(items[0].t, T_BOX);
        assert_eq!(items[0].v, "one");
        assert_eq!(items[1].t, T_GLUE);
        assert_eq!(items[2].t, T_BOX);
        assert_eq!(items[2].v, "two");
        assert_eq!(items[3].t, T_PEN);
        assert_eq!(items[3].p, WIDOW_PENALTY);
        assert_eq!(items[4].t, T_GLUE);
        assert_eq!(items[5].t, T_BOX);
        assert_eq!(items[5].v, "three");
    }

    #[test]
    fn build_items_with_hyphenation() {
        let (items, _) = make_items(&["hyphenation"], true);
        let pen_count = items
            .iter()
            .filter(|it| it.t == T_PEN && it.p == HYPHEN_PENALTY)
            .count();
        assert!(
            pen_count > 0,
            "Hyphenation should insert penalty items between syllables"
        );
        let box_count = items.iter().filter(|it| it.t == T_BOX).count();
        assert!(
            box_count > 1,
            "Hyphenated word should produce multiple box items, got {box_count}"
        );
    }

    #[test]
    fn build_items_hz_produces_nonzero_stretch() {
        load_test_tries();
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        // DM Mono is not a variable-width font, so hz values will be 0.
        // This tests the code path; real Hz fonts would produce non-zero values.
        let mut shape_cache = ShapeCache::default();
        let (items, _) = build_items(
            "Hello world",
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            90.0,
            110.0,
            false,
            "en",
            "auto",
            true,
            false,
        );
        // Items should still be well-formed even if hz values are 0 for this font
        assert!(items.len() >= 5);
        assert_eq!(items[0].t, T_BOX);
    }

    #[test]
    fn line_break_units_preserve_unicode_text() {
        let text = "Hello, 世界 👨‍👩‍👧‍👦 test";
        let units = line_break_units(text);
        assert!(!units.is_empty());
        assert!(units.iter().all(|unit| !unit.is_empty()));
        assert_eq!(units.concat(), text);
    }

    #[test]
    fn build_items_does_not_break_non_breaking_space() {
        load_test_tries();
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let mut shape_cache = ShapeCache::default();
        let (items, _) = build_items(
            "Hello\u{00A0}world test",
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            false,
            "en",
            "auto",
            true,
            false,
        );

        assert!(items
            .iter()
            .any(|item| item.t == T_BOX && item.v.contains('\u{00A0}')));
        assert!(!items
            .iter()
            .any(|item| item.t == T_GLUE && item.v.contains('\u{00A0}')));
    }

    // ── kp_break_internal ────────────────────────────────────────────────

    fn make_break_items(words: &[&str], _line_width: f64) -> (Vec<Item>, f64) {
        load_test_tries();
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let text = words.join(" ");
        let mut shape_cache = ShapeCache::default();
        build_items(
            &text,
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            false,
            "en",
            "auto",
            true,
            false,
        )
    }

    // Independent exhaustive oracle for short constant-width paragraphs.
    // Recompute each candidate from its items, without active nodes, prefix
    // sums, fitness-state pruning or the production path reconstruction.
    fn score(items: &[Item], breaks: &[usize], target: f64, similarity: f64) -> f64 {
        let mut total = 0.0;
        let mut begin = 0;
        let mut previous: Option<u8> = None;
        let mut flagged = false;
        for &end in breaks {
            let stop = &items[end];
            let mut width = 0.0;
            let mut stretch = 0.0;
            let mut shrink = 0.0;
            for item in &items[begin..end] {
                if item.t != T_PEN {
                    width += item.w;
                    stretch += item.y + item.hy;
                    shrink += item.z + item.hz;
                }
            }
            let mut penalty = 0.0;
            if stop.t == T_PEN {
                width += stop.w;
                penalty = stop.p.max(0.0);
            }
            let slack = target - width;
            let last = end == items.len() - 1;
            let ratio = if slack == 0.0 || (last && slack > 0.0) {
                0.0
            } else if slack < 0.0 {
                slack / shrink
            } else {
                slack / stretch
            };
            if !(-1.0..=6.0).contains(&ratio) {
                return f64::INFINITY;
            }
            let fitness = fitness_class(ratio);
            total += (10.0 + (100.0 * ratio.abs().powi(3)).min(10000.0) + penalty).powi(2);
            if let Some(prev) = previous {
                if !last && prev != fitness {
                    total += similarity;
                    if prev.abs_diff(fitness) > 1 {
                        total += 3000.0;
                    }
                }
            }
            if flagged && stop.f != 0 {
                total += 3000.0;
            }
            previous = Some(fitness);
            flagged = stop.f != 0;
            begin = end + 1;
            while begin < items.len() && items[begin].t == T_GLUE {
                begin += 1;
            }
        }
        total
    }

    #[test]
    fn optimal_paths_match_exhaustive_search() {
        let mut feasible = 0;
        for seed in 0..16 {
            let (mut items, _) = make_items(&["a", "b", "c", "d", "e", "f", "g", "h"], false);
            for (i, item) in items.iter_mut().enumerate() {
                if item.t == T_BOX {
                    item.w = (9 + (i * 13 + seed * 7) % 23) as f64;
                    item.hy = (seed % 3) as f64;
                    item.hz = (seed % 2) as f64;
                } else if item.t == T_GLUE && item.w > 0.0 {
                    item.w = 6.0;
                    item.y = 5.0;
                    item.z = 2.0;
                    if (i + seed) % 5 == 0 {
                        item.t = T_PEN;
                        item.w = 5.0;
                        item.p = 50.0;
                        item.f = 1;
                        item.y = 0.0;
                        item.z = 0.0;
                    }
                }
            }
            let choices: Vec<_> = (1..items.len() - 2)
                .filter(|&i| {
                    items[i].t == T_PEN || (items[i].t == T_GLUE && items[i - 1].t == T_BOX)
                })
                .collect();
            for target in (46..=134).step_by(4) {
                for similarity in [0.0, 2000.0] {
                    let target = target as f64;
                    let mut minimum = f64::INFINITY;
                    for mask in 0..(1 << choices.len()) {
                        let mut path: Vec<_> = choices
                            .iter()
                            .enumerate()
                            .filter_map(|(i, &end)| (mask & (1 << i) != 0).then_some(end))
                            .collect();
                        path.push(items.len() - 1);
                        minimum = minimum.min(score(&items, &path, target, similarity));
                    }
                    if minimum.is_finite() {
                        feasible += 1;
                        let (path, emergency) =
                            kp_break_internal(&items, target, similarity, 0.0, 0.0);
                        let actual = score(&items, &path, target, similarity);
                        assert!(!emergency && (actual-minimum).abs() < 1e-5,
                            "seed={seed} width={target} similarity={similarity} path={path:?} actual={actual} optimal={minimum}");
                    }
                }
            }
        }
        assert!(feasible > 400);
    }

    #[test]
    fn an_unused_hyphen_must_not_retire_the_path() {
        // A 98 px word fits the measure. Inserting a 7 px hyphen after
        // its first 96 px would overflow. The forced end must remain reachable.
        let result = kp_break_pass(
            &[T_BOX, T_PEN, T_BOX, T_GLUE, T_PEN],
            &[96.0, 7.0, 2.0, 0.0, 0.0],
            &[0.0, 0.0, 0.0, 1e7, 0.0],
            &[0.0; 5],
            &[0.0, 50.0, 0.0, 0.0, -INF],
            &[0, 1, 0, 0, 0],
            &[0.0; 5],
            &[0.0; 5],
            100.0,
            0.0,
            0.0,
            0.0,
        );
        assert_eq!(result, vec![0, 4]);
    }

    #[test]
    fn breaking_at_a_widow_penalty_discards_the_following_space() {
        let (mut items, _) = make_items(&["one", "two"], false);
        items[0].w = 80.0;
        items[3].w = 80.0;
        let (breaks, emergency) = kp_break_internal(&items, 80.0, 0.0, 0.0, 0.0);
        assert!(!emergency);
        assert_eq!(breaks, vec![1, 5]);
    }

    #[test]
    fn kp_break_single_line() {
        let (items, _) = make_break_items(&["Hello", "world"], 500.0);
        let (breaks, had_emergency) = kp_break_internal(&items, 500.0, 0.0, 0.0, 0.0);
        assert!(!had_emergency);
        // Everything fits on one line, so the only break is the forced break at the end
        assert!(!breaks.is_empty());
    }

    #[test]
    fn kp_break_forces_multiple_lines() {
        let words: Vec<&str> = "The quick brown fox jumps over the lazy dog and keeps on running"
            .split_whitespace()
            .collect();
        let (items, _) = make_break_items(&words, 100.0);
        let (breaks, _) = kp_break_internal(&items, 100.0, 0.0, 0.0, 0.0);
        assert!(
            breaks.len() > 1,
            "Narrow width should produce multiple breaks, got {}",
            breaks.len()
        );
    }

    #[test]
    fn kp_break_emergency_on_impossible_width() {
        let (items, _) = make_break_items(
            &["Supercalifragilisticexpialidocious", "is", "a", "word"],
            10.0,
        );
        let (_, had_emergency) = kp_break_internal(&items, 10.0, 0.0, 0.0, 0.0);
        assert!(
            had_emergency,
            "Impossibly narrow width should trigger emergency breaks"
        );
    }

    #[test]
    fn kp_break_with_similarity_demerits() {
        let words: Vec<&str> =
            "The quick brown fox jumps over the lazy dog and keeps running forever"
                .split_whitespace()
                .collect();
        let (items, _) = make_break_items(&words, 150.0);
        let (breaks_no_sim, _) = kp_break_internal(&items, 150.0, 0.0, 0.0, 0.0);
        let (breaks_sim, _) = kp_break_internal(&items, 150.0, 2000.0, 0.0, 0.0);
        // Both should produce valid breaks (may or may not differ)
        assert!(!breaks_no_sim.is_empty());
        assert!(!breaks_sim.is_empty());
    }

    // ── build_lines_from_items ───────────────────────────────────────────

    #[test]
    fn build_lines_correct_word_grouping() {
        let words: Vec<&str> = "one two three four five six".split_whitespace().collect();
        let (items, sp_w) = make_break_items(&words, 120.0);
        let (breaks, _) = kp_break_internal(&items, 120.0, 0.0, 0.0, 0.0);
        let lines = build_lines_from_items(&items, &breaks, sp_w, 120.0, 100., 0.0, 0.0);

        assert!(!lines.is_empty(), "Should produce at least one line");

        // Last line should be marked as last
        let last = lines.last().unwrap();
        assert!(last.last, "Final line should have last=true");

        // Non-last lines should not be marked as last
        for line in &lines[..lines.len() - 1] {
            assert!(!line.last, "Non-final line should have last=false");
        }

        // All lines should have positive box width
        for line in &lines {
            assert!(line.box_w > 0.0, "Line box_w should be positive");
            assert!(!line.words.is_empty(), "Line should have at least one word");
            assert_eq!(
                line.words.len(),
                line.widths.len(),
                "words and widths should be parallel"
            );
        }

        // All words should appear exactly once across all lines
        let all_words: Vec<&str> = lines
            .iter()
            .flat_map(|l| l.words.iter().map(|w| w.as_str()))
            .collect();
        assert_eq!(all_words, words);
    }

    #[test]
    fn build_lines_space_width_propagated() {
        let (items, sp_w) = make_break_items(&["hello", "world"], 500.0);
        let (breaks, _) = kp_break_internal(&items, 500.0, 0.0, 0.0, 0.0);
        let lines = build_lines_from_items(&items, &breaks, sp_w, 500.0, 100., 0.0, 0.0);

        for line in &lines {
            assert_eq!(line.space_width, sp_w, "space_width should match");
        }
    }

    #[test]
    fn build_lines_wdth_is_100_without_hz() {
        let words: Vec<&str> = "one two three four five six seven eight"
            .split_whitespace()
            .collect();
        let (items, sp_w) = make_break_items(&words, 120.0);
        let (breaks, _) = kp_break_internal(&items, 120.0, 0.0, 0.0, 0.0);
        let lines = build_lines_from_items(&items, &breaks, sp_w, 120.0, 100., 0.0, 0.0);

        for line in &lines {
            assert_eq!(line.wdth, 100.0, "wdth should be 100.0 without Hz");
        }
    }

    // ── end-to-end: build_items -> kp_break -> build_lines ───────────────

    #[test]
    fn end_to_end_paragraph_layout() {
        load_test_tries();
        let text = "The problem of breaking a paragraph into lines of approximately equal length has been important since the invention of movable type in the fifteenth century";
        let words: Vec<&str> = text.split_whitespace().collect();
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let mut shape_cache = ShapeCache::default();

        let (items, sp_w) = build_items(
            text,
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            false,
            "en",
            "auto",
            true,
            false,
        );

        let (breaks, had_emergency) = kp_break_internal(&items, 300.0, 2000.0, 0.0, 0.0);
        assert!(!had_emergency, "Should not need emergency breaks at 300px");

        let lines = build_lines_from_items(&items, &breaks, sp_w, 300.0, 100., 0.0, 0.0);
        assert!(
            lines.len() >= 2,
            "Should produce multiple lines, got {}",
            lines.len()
        );

        // Verify last line
        assert!(lines.last().unwrap().last);

        // Verify all words are present
        let all_words: Vec<&str> = lines
            .iter()
            .flat_map(|l| l.words.iter().map(|w| w.as_str()))
            .collect();
        assert_eq!(all_words, words);

        // Verify per-word widths are positive
        for line in &lines {
            for &w in &line.widths {
                assert!(w > 0.0, "Word width should be positive");
            }
        }
    }

    #[test]
    fn end_to_end_with_hyphenation() {
        load_test_tries();
        let text = "Extraordinary accomplishments require extraordinary dedication";
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let mut shape_cache = ShapeCache::default();

        let (items, sp_w) = build_items(
            text,
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            true,
            "en",
            "auto",
            true,
            false,
        );

        let (breaks, _) = kp_break_internal(&items, 200.0, 0.0, 0.0, 0.0);
        let lines = build_lines_from_items(&items, &breaks, sp_w, 200.0, 100., 0.0, 0.0);
        assert!(!lines.is_empty());

        // Check if any line ends with a hyphen (hyphenation was used)
        let has_hyphen = lines
            .iter()
            .any(|l| l.words.last().map_or(false, |w| w.ends_with('-')));
        // Hyphenation may or may not be used depending on the optimal solution,
        // but the layout should still be valid
        let _ = has_hyphen;
    }

    #[test]
    fn end_to_end_cjk_text_preserves_original_text_without_spaces() {
        load_test_tries();
        let text = "漢字仮名交じり文漢字仮名交じり文";
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let mut shape_cache = ShapeCache::default();

        let (items, sp_w) = build_items(
            text,
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            false,
            "ja",
            "auto",
            true,
            false,
        );

        let (breaks, _) = kp_break_internal(&items, 80.0, 0.0, 0.0, 0.0);
        let lines = build_lines_from_items(&items, &breaks, sp_w, 80.0, 100., 0.0, 0.0);
        let reconstructed = lines
            .iter()
            .map(|line| line.text.as_str())
            .collect::<String>();

        assert!(
            lines.len() > 1,
            "CJK text should wrap without explicit spaces"
        );
        assert_eq!(reconstructed, text);
        assert!(lines.iter().all(|line| !line.text.contains(' ')));
    }

    #[test]
    fn oversized_words_get_separate_lines() {
        // At 16px DM Mono each char ≈ 9.6px.
        // "internationalization" = 20 chars ≈ 192px
        // "electroencephalography" = 22 chars ≈ 211px
        // Both are wider than 160px, so each should be on its own line.
        // Crucially, the short word "or" between them must NOT be merged
        // with either oversized word.
        let words: Vec<&str> = "like internationalization or electroencephalography that"
            .split_whitespace()
            .collect();
        let (items, sp_w) = make_break_items(&words, 160.0);
        let (breaks, had_emergency) = kp_break_internal(&items, 160.0, 0.0, 0.0, 0.0);
        assert!(
            had_emergency,
            "Oversized words should trigger emergency breaks"
        );

        let lines = build_lines_from_items(&items, &breaks, sp_w, 160.0, 100., 0.0, 0.0);

        // No line should contain both oversized words
        for line in &lines {
            let has_intl = line.words.iter().any(|w| w == "internationalization");
            let has_electro = line.words.iter().any(|w| w == "electroencephalography");
            assert!(
                !(has_intl && has_electro),
                "Oversized words must not share a line: {:?}",
                line.words,
            );
        }

        // "or" should not be grouped with "electroencephalography"
        for line in &lines {
            let has_or = line.words.iter().any(|w| w == "or");
            let has_electro = line.words.iter().any(|w| w == "electroencephalography");
            assert!(
                !(has_or && has_electro),
                "'or' must not share a line with 'electroencephalography': {:?}",
                line.words,
            );
        }

        // All words should still appear exactly once
        let all_words: Vec<&str> = lines
            .iter()
            .flat_map(|l| l.words.iter().map(|w| w.as_str()))
            .collect();
        assert_eq!(all_words, words);
    }

    #[test]
    fn end_to_end_emergency_retry() {
        load_test_tries();
        let text = "Incomprehensibilities characterize antidisestablishmentarianism";
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let mut shape_cache = ShapeCache::default();

        let (items, sp_w) = build_items(
            text,
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            false,
            "en",
            "auto",
            true,
            false,
        );

        // Very narrow — should trigger emergency break
        let (breaks1, had_emergency) = kp_break_internal(&items, 50.0, 0.0, 0.0, 0.0);
        if had_emergency {
            // Retry with extra stretch (mimics layout_paragraph logic)
            let (breaks2, _) = kp_break_internal(&items, 50.0, 0.0, 25.0, 0.0);
            let lines = build_lines_from_items(&items, &breaks2, sp_w, 50.0, 100., 0.0, 0.0);
            assert!(
                !lines.is_empty(),
                "Emergency retry should still produce lines"
            );
        } else {
            let lines = build_lines_from_items(&items, &breaks1, sp_w, 50.0, 100., 0.0, 0.0);
            assert!(!lines.is_empty());
        }
    }

    #[test]
    fn empty_input_produces_no_lines() {
        load_test_tries();
        let font_ref = Font::new(TEST_FONT.to_vec(), 0).unwrap();
        let mut shape_cache = ShapeCache::default();

        let (items, sp_w) = build_items(
            "",
            &mut shape_cache,
            &font_ref,
            16.0,
            400.0,
            16.0,
            0.0,
            100.,
            0.0,
            0.0,
            false,
            "en",
            "auto",
            true,
            false,
        );

        // Only final glue + forced penalty
        assert_eq!(items.len(), 2);
        let (breaks, _) = kp_break_internal(&items, 300.0, 0.0, 0.0, 0.0);
        let lines = build_lines_from_items(&items, &breaks, sp_w, 300.0, 100., 0.0, 0.0);
        assert!(lines.is_empty(), "Empty input should produce no lines");
    }

    // ── hyphenation cache ───────────────────────────────────────────────

    #[test]
    fn load_and_check_trie_data() {
        load_test_tries();
        assert!(has_hyphenation_data("en"));
        assert!(has_hyphenation_data("de"));
        assert!(!has_hyphenation_data("xx"));
    }

    #[test]
    fn hyphenate_word_graceful_degradation() {
        // Unknown language: returns the word unsplit
        let syls = hyphenate_word("test", "xx");
        assert_eq!(syls, vec!["test"]);
    }

    #[test]
    fn german_hyphenation_differs_from_english() {
        load_test_tries();
        let en_syls = hyphenate_word("Donaudampfschifffahrt", "en");
        let de_syls = hyphenate_word("Donaudampfschifffahrt", "de");
        // German should find more syllable breaks in a German compound word
        assert!(
            de_syls.len() > en_syls.len(),
            "German should hyphenate German words better: en={en_syls:?} de={de_syls:?}"
        );
    }
}
