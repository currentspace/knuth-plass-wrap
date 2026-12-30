// Styled input uses the same active-node search as the single-font API.
// Each source unit has one identity across every candidate line and reflow.
use super::*;
use serde::Deserialize;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Style {
    font: u32,
    font_size: f64,
    font_weight: f64,
    stretch: f64,
    opsz: f64,
    ital: f64,
    lang: String,
    liga: bool,
    hyphenate: bool,
    nowrap: bool,
    #[serde(skip)]
    limits: Option<(f64, f64)>,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Break {
    #[default]
    None,
    Unicode,
    Space,
    Wbr,
    SoftHyphen,
    Hyphen,
    Hard,
    End,
}

#[derive(Deserialize, Serialize)]
struct Unit {
    style: Option<usize>,
    text: String,
    gap: bool,
    opportunity: Break,
    leading: f64,
    trailing: f64,
}

#[derive(Default)]
struct Metrics {
    width: f64,
    gap: f64,
    hyphen: f64,
    post_break: f64,
    em: f64,
    size: f64,
    missing: bool,
    start: f64,
    end: f64,
    inter: f64,
    grow: f64,
    compress: f64,
    wdth: f64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Line {
    start: usize,
    end: usize,
    natural_width: f64,
    optical_start: f64,
    optical_end: f64,
    break_kind: Break,
    widths: Vec<f64>,
    inter_character: Vec<f64>,
    gaps: Vec<f64>,
    adjustments: Vec<f64>,
    tracking: f64,
    adjustment: f64,
    missing_glyphs: bool,
    overfull: bool,
}

#[derive(Serialize)]
struct Output {
    #[serde(rename = "primarySpace")]
    primary_space: f64,
    lines: Vec<Line>,
    // Extra boundaries only, in source unit order and UTF-16 offsets.
    splits: Vec<(usize, usize)>,
}

fn east_asian(c: char) -> bool {
    matches!(c as u32, 0x1100..=0x11ff | 0x2e80..=0x30ff | 0x3100..=0x31ff |
        0x3400..=0x9fff | 0xac00..=0xd7af | 0xf900..=0xfaff | 0xff01..=0xffef |
        0x20000..=0x323af)
}

// ICU also finds word boundaries in scripts that do not require spaces.
// Only East Asian boundaries participate in inter-character justification.
fn uses_segmenter(c: char) -> bool {
    east_asian(c)
        || (!c.is_ascii()
            && matches!(
                unicode::script(c as u32),
                Script::THAI | Script::LAO | Script::KHMER | Script::MYANMAR
            ))
}

// Segment the entire paragraph, not each inline separately. An opening
// bracket or a combining mark can live in a different element from its base.
fn unicode_breaks(input: &[Unit], styles: &[Style]) -> HashMap<usize, Vec<usize>> {
    let mut result = HashMap::new();
    if !input.iter().any(|u| u.text.chars().any(uses_segmenter)) {
        return result;
    }
    let mut text = String::new();
    let mut spans = Vec::new();
    for (i, unit) in input.iter().enumerate() {
        let start = text.len();
        text.push_str(&unit.text);
        if text.len() > start {
            spans.push((start, text.len(), i));
        }
        if unit.gap {
            text.push(' ');
        }
        match unit.opportunity {
            Break::Hard => text.push('\n'),
            Break::Wbr => text.push('\u{200b}'),
            Break::SoftHyphen => text.push('\u{ad}'),
            _ => {}
        }
    }
    let mut pos = 0;
    for boundary in LineSegmenter::new_auto(Default::default())
        .segment_str(&text)
        .skip(1)
    {
        while pos < spans.len() && spans[pos].1 < boundary {
            pos += 1;
        }
        let Some(&(start, end, i)) = spans.get(pos) else {
            break;
        };
        let u = &input[i];
        if boundary <= start
            || boundary >= text.len()
            || (boundary == end && (u.gap || u.opportunity != Break::None))
            || u.style.and_then(|s| styles.get(s)).is_none_or(|s| s.nowrap)
            || (boundary == end && input.get(i + 1).is_some_and(|next| next.style.is_none()))
        {
            continue;
        }
        let left = text[..boundary].chars().next_back();
        let right = text[boundary..].chars().next();
        if left.is_some_and(uses_segmenter) || right.is_some_and(uses_segmenter) {
            result
                .entry(i)
                .or_insert_with(Vec::new)
                .push(boundary - start);
        }
    }
    result
}

// Look up whole words, even through inline markup. Never ask the dictionary
// to guess at either half independently. An explicit hint, an opt-out or a
// change of language anywhere in the word takes precedence.
fn dictionary_breaks(
    input: &[Unit],
    styles: &[Style],
    unicode: &HashMap<usize, Vec<usize>>,
) -> HashMap<usize, Vec<usize>> {
    let mut result = HashMap::new();
    if !styles.iter().any(|s| s.hyphenate) {
        return result;
    }
    let mut next = 0;
    for word in
        input.split_inclusive(|u| u.gap || matches!(u.opportunity, Break::Hard | Break::End))
    {
        let first = next;
        next += word.len();
        if word.iter().enumerate().any(|(i, u)| {
            matches!(u.opportunity, Break::SoftHyphen | Break::Wbr)
                || unicode.contains_key(&(first + i))
        }) {
            continue;
        }
        // A separate space or hard break can follow the last letter.
        let mut letters = word.iter().filter(|u| !u.text.is_empty());
        let Some(style) = letters
            .next()
            .and_then(|u| u.style)
            .and_then(|i| styles.get(i))
        else {
            continue;
        };
        if !style.hyphenate
            || style.nowrap
            || letters.any(|u| {
                u.style.and_then(|i| styles.get(i)).is_none_or(|other| {
                    !other.hyphenate
                        || other.nowrap
                        || dictionary_tag(&style.lang) != dictionary_tag(&other.lang)
                })
            })
        {
            continue;
        }

        let joined;
        let text = if let [single] = word {
            single.text.as_str()
        } else {
            joined = word.iter().map(|u| u.text.as_str()).collect::<String>();
            &joined
        };
        let mut unit = 0;
        let mut offset = 0;
        let parts = dictionary_parts(text, &style.lang);
        for piece in parts.iter().take(parts.len().saturating_sub(1)) {
            offset += piece.len();
            while offset > word[unit].text.len() {
                offset -= word[unit].text.len();
                unit += 1;
            }
            result
                .entry(first + unit)
                .or_insert_with(Vec::new)
                .push(offset);
        }
    }
    result
}

fn expand(input: Vec<Unit>, styles: &[Style]) -> (Vec<Unit>, Vec<(usize, usize)>) {
    let mut boundaries = unicode_breaks(&input, styles);
    let mut hyphens = dictionary_breaks(&input, styles, &boundaries);
    let mut units = Vec::with_capacity(input.len());
    let mut splits = Vec::new();
    for (i, mut unit) in input.into_iter().enumerate() {
        let (kind, cuts) = match boundaries.remove(&i) {
            Some(cuts) => (Break::Unicode, cuts),
            None => (Break::Hyphen, hyphens.remove(&i).unwrap_or_default()),
        };
        let mut start = 0;
        let mut offset = 0;
        for end in cuts {
            if end == unit.text.len() {
                unit.opportunity = kind;
                continue;
            }
            let text = &unit.text[start..end];
            offset += text.encode_utf16().count();
            splits.push((i, offset));
            units.push(Unit {
                text: text.into(),
                style: unit.style,
                gap: false,
                opportunity: kind,
                leading: unit.leading,
                trailing: 0.,
            });
            unit.leading = 0.;
            start = end;
        }
        if start > 0 {
            unit.text.drain(..start);
        }
        units.push(unit);
    }
    (units, splits)
}

// A fractional margin uses the actual glyph advance in its own face.
// Keep decorated inline edges inside the measure.
fn optical_weights(unit: &Unit) -> (f64, f64) {
    let left = match unit.text.chars().next() {
        Some('“' | '‘' | '«' | '‹' | '"' | '\'' | '「' | '『' | '《' | '〈') => 0.65,
        Some('(' | '[' | '（' | '【') => 0.35,
        _ => 0.,
    };
    let right = match unit.text.chars().next_back() {
        Some('.' | ',' | '،' | '۔' | '。' | '、' | '，' | '．') => 0.75,
        Some('”' | '’' | '»' | '›' | '"' | '\'' | '」' | '』' | '》' | '〉') => 0.65,
        Some(':' | ';' | '؛' | '؟' | '!' | '?' | ')' | ']' | '！' | '？' | '）' | '】' | '-') => {
            0.35
        }
        Some('—' | '–') => 0.2,
        _ => 0.,
    };
    (
        if unit.leading > 0. { 0. } else { left },
        if unit.trailing > 0. { 0. } else { right },
    )
}

impl Metrics {
    fn edges(&mut self, u: &Unit, amount: f64, first: f64, last: f64) {
        if u.opportunity == Break::Unicode && u.text.chars().any(east_asian) {
            self.inter = self.size * 0.1;
        }
        if amount == 0. {
            return;
        }
        let (left, right) = optical_weights(u);
        self.start = (left * first * amount).min(self.width.max(0.));
        self.end = if matches!(u.opportunity, Break::Hyphen | Break::SoftHyphen) {
            self.hyphen.max(0.) * 0.35 * amount
        } else {
            (right * last * amount).min(self.width.max(0.))
        };
    }
}

impl Style {
    // Break policy changes the available breakpoints, not glyph selection.
    fn shapes_like(&self, other: &Self) -> bool {
        self.font == other.font
            && self.font_size == other.font_size
            && self.font_weight == other.font_weight
            && self.stretch == other.stretch
            && self.opsz == other.opsz
            && self.ital == other.ital
            && self.lang == other.lang
            && self.liga == other.liga
    }

    fn width(&self, fraction: f64) -> f64 {
        let Some((low, high)) = self.limits else {
            return self.stretch;
        };
        let limit = if fraction < 0. { low } else { high };
        self.stretch + (limit - self.stretch) * fraction.abs()
    }
}

fn measure(
    units: &[Unit],
    styles: &[Style],
    fonts: &mut HashMap<u32, RegisteredFont>,
    opts: Options,
    fraction: f64,
) -> Result<Vec<Metrics>, &'static str> {
    let mut result = Vec::with_capacity(units.len());
    // Preparing the variable-axis instance per word is unnecessary for
    // long spans of the same style. Keep one per distinct style instead.
    let mut instances = HashMap::new();
    let mut prefix = String::new();
    let mut prefix_width = 0.0;
    let mut previous = None;
    for (position, unit) in units.iter().enumerate() {
        let Some(index) = unit.style else {
            result.push(Metrics::default());
            previous = None;
            continue;
        };
        let style = styles.get(index).ok_or("Unknown run style")?;
        let wdth = style.width(fraction);
        let entry = fonts
            .get_mut(&style.font)
            .ok_or("Unknown layout font handle")?;
        let font = entry.font.as_ref().ok_or("Invalid layout font")?;
        let instance = instances.entry(index).or_insert_with(|| {
            entry
                .shape_cache
                .instance(font, style.font_weight, style.opsz, style.ital, wdth)
        });
        let mut env = ShapeEnv {
            font_ref: font,
            shape_cache: &mut entry.shape_cache,
            font_size_px: style.font_size,
            features: features(style.liga),
            liga: style.liga,
            tex: opts.tex,
            font_weight: style.font_weight,
            opsz: style.opsz,
            ital: style.ital,
            lang: &style.lang,
            dir: "auto",
        };
        // A style-neutral inline boundary is not a shaping boundary. Use the
        // change in prefix advance so kerning and ligatures survive links.
        if !previous.is_some_and(|prev| style.shapes_like(prev)) || unit.leading > 0.0 {
            prefix.clear();
            prefix_width = 0.0;
        }
        prefix.push_str(&unit.text);
        let m = env.metrics(Some(instance), &prefix, wdth);
        let mut metrics = Metrics {
            width: m.advance - prefix_width + unit.leading + unit.trailing,
            em: unit.text.chars().count() as f64 * style.font_size,
            size: style.font_size,
            wdth,
            missing: m.missing,
            ..Metrics::default()
        };
        let next = units
            .get(position + 1)
            .filter(|next| {
                unit.trailing == 0.
                    && next.leading == 0.
                    && next
                        .style
                        .and_then(|i| styles.get(i))
                        .is_some_and(|other| style.shapes_like(other))
            })
            .map_or("", |u| u.text.as_str());
        if unit.gap {
            let space = env.gap(Some(instance), &prefix, next, wdth);
            metrics.gap = space.advance;
            metrics.missing |= space.missing;
        }
        if matches!(unit.opportunity, Break::SoftHyphen | Break::Hyphen) {
            let (hyphen, post_break) = env.hyphen(Some(instance), &prefix, m.advance, wdth, next);
            metrics.hyphen = hyphen.advance;
            metrics.post_break = post_break;
            metrics.missing |= hyphen.missing;
        }
        let mut first = 0.;
        let mut last = 0.;
        if opts.optical_margin > 0. {
            let (left, right) = optical_weights(unit);
            if left > 0. {
                first = env.shape(
                    Some(instance),
                    &unit.text.chars().next().unwrap().to_string(),
                    wdth,
                );
            }
            if right > 0. {
                last = env.shape(
                    Some(instance),
                    &unit.text.chars().next_back().unwrap().to_string(),
                    wdth,
                );
            }
        }
        metrics.edges(unit, opts.optical_margin, first, last);
        previous = (!unit.gap
            && unit.trailing == 0.0
            && matches!(
                unit.opportunity,
                Break::None | Break::Hyphen | Break::SoftHyphen
            ))
        .then_some(style);
        prefix_width = m.advance;
        result.push(metrics);
    }
    Ok(result)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    tracking: f64,
    last_line_min_width: f64,
    tex: bool,
    stretch: f64,
    shrink: f64,
    pull: f64,
    optical_margin: f64,
    hz_min: f64,
    hz_max: f64,
    #[serde(skip)]
    primary_space: f64,
}

impl Options {
    fn gap(self, natural: f64) -> f64 {
        natural - (natural - self.primary_space).max(0.) * self.pull
    }
}

impl Line {
    fn fit(&mut self, spans: &[Metrics], target: f64, kind: Break, opts: Options) {
        let last = spans.last().unwrap();
        let internal = &spans[..spans.len() - 1];
        let natural_gaps = internal.iter().map(|m| m.gap).sum::<f64>();
        let gaps = internal.iter().map(|m| opts.gap(m.gap)).sum::<f64>();
        let hyphen = matches!(kind, Break::Hyphen | Break::SoftHyphen);
        let mark = if hyphen { last.hyphen } else { 0.0 };
        let width = spans.iter().map(|m| m.width).sum::<f64>() + gaps + mark;
        let left = spans.iter().find(|m| m.em > 0.).map_or(0., |m| m.start);
        let mut right = spans.iter().rfind(|m| m.em > 0.).map_or(0., |m| m.end);
        let ragged = matches!(kind, Break::Hard | Break::End);
        if ragged {
            right = right.min((width - left - target).max(0.));
        }
        let slack = target - width + left + right;
        let slack = if ragged { slack.min(0.) } else { slack };
        let em = spans.iter().map(|m| m.em).sum::<f64>()
            + internal
                .iter()
                .filter(|m| m.gap > 0.)
                .map(|m| m.size)
                .sum::<f64>()
            + if hyphen { last.size } else { 0.0 };
        let flex = if slack < 0. {
            opts.shrink
        } else {
            opts.stretch
        };
        let inter = if slack > 0. {
            internal.iter().map(|m| m.inter).sum::<f64>()
        } else {
            0.
        };
        let capacity = gaps * flex + inter + em * opts.tracking;
        let tracking = if capacity > 0. {
            (slack / capacity).clamp(-1., 1.) * opts.tracking
        } else {
            0.
        };
        let remaining = slack - tracking * em;
        let inter_ratio = if inter > 0. {
            remaining / (inter + gaps * flex)
        } else {
            0.
        };
        let ratio = if gaps > 0. {
            ((remaining - inter_ratio * inter) / gaps).max(-opts.shrink)
        } else {
            0.
        };
        self.natural_width = width + natural_gaps - gaps;
        self.optical_start = left;
        self.optical_end = right;
        self.break_kind = kind;
        self.widths = spans.iter().map(|m| m.wdth).collect();
        self.inter_character = spans.iter().map(|m| m.inter * inter_ratio).collect();
        *self.inter_character.last_mut().unwrap() = 0.;
        self.tracking = tracking;
        self.adjustment = tracking * em + ratio * gaps + gaps - natural_gaps + inter * inter_ratio;
        self.overfull = self.natural_width + self.adjustment - left - right > target + 0.1;
        self.missing_glyphs = spans.iter().any(|m| m.missing);
        self.gaps = spans.iter().map(|m| m.gap).collect();
        *self.gaps.last_mut().unwrap() = 0.;
        self.adjustments = self
            .gaps
            .iter()
            .map(|&g| opts.gap(g) * (1. + ratio) - g)
            .collect();
    }
}

fn solve(
    units: &[Unit],
    metrics: &[Metrics],
    target: f64,
    similarity: f64,
    opts: Options,
) -> Vec<Line> {
    let mut result = Vec::new();
    let mut begin = 0;
    for (last, unit) in units.iter().enumerate() {
        if !matches!(unit.opportunity, Break::Hard | Break::End) {
            continue;
        }
        let mut items = Vec::new();
        let last_space = (begin..last)
            .rev()
            .find(|&i| units[i].opportunity == Break::Space);
        let mut end_hang = 0.;
        for i in begin..=last {
            let m = &metrics[i];
            let u = &units[i];
            let item = |t, w| Item {
                t,
                w,
                source_end: i + 1,
                ..Item::default()
            };
            if !u.text.is_empty() {
                end_hang = m.end;
                items.push(Item {
                    optical: m.start,
                    hy: opts.tracking * m.em + m.grow,
                    hz: opts.tracking * m.em + m.compress,
                    ..item(T_BOX, m.width)
                });
            }
            if i == last {
                break;
            }
            if u.gap {
                if u.opportunity == Break::None || (!opts.tex && Some(i) == last_space) {
                    items.push(Item {
                        optical: end_hang,
                        p: if u.opportunity == Break::None {
                            INF
                        } else {
                            WIDOW_PENALTY
                        },
                        ..item(T_PEN, 0.0)
                    });
                }
                let factor = space_factor(&u.text, opts.tex);
                items.push(Item {
                    optical: end_hang,
                    y: opts.gap(m.gap) * opts.stretch * factor + m.size * opts.tracking,
                    z: opts.gap(m.gap) * opts.shrink / factor + m.size * opts.tracking,
                    ..item(T_GLUE, opts.gap(m.gap))
                });
            } else if u.opportunity == Break::Unicode {
                items.push(Item {
                    y: m.inter,
                    optical: end_hang,
                    ..item(T_GLUE, 0.)
                });
            } else if matches!(
                u.opportunity,
                Break::SoftHyphen | Break::Hyphen | Break::Wbr
            ) {
                let hyphen = u.opportunity != Break::Wbr;
                items.push(Item {
                    f: u8::from(hyphen),
                    p: if hyphen { HYPHEN_PENALTY } else { 0.0 },
                    post_break: m.post_break,
                    optical: end_hang,
                    ..item(T_PEN, m.hyphen)
                });
            }
        }
        items.push(Item {
            t: T_PEN,
            p: -INF,
            optical: end_hang,
            source_end: last + 1,
            ..Item::default()
        });
        let search = |extra| {
            kp_break_with_ending(
                &items,
                target,
                similarity,
                extra,
                0.0,
                target * opts.last_line_min_width,
                opts.tex,
            )
        };
        let (mut breaks, emergency) = search(0.);
        if emergency {
            breaks = search(target * 0.5).0;
        }
        for b in breaks {
            let end = items[b].source_end;
            let mut line = Line {
                start: begin,
                end,
                ..Line::default()
            };
            line.fit(
                &metrics[begin..end],
                target,
                units[end - 1].opportunity,
                opts,
            );
            result.push(line);
            begin = end;
        }
    }
    result
}

// CSS stacks use the same segmentation and search as registered fonts.
// Expose the partition once so the browser can batch all DOM reads before
// returning advances. File-backed layout stays a single WASM call.
#[wasm_bindgen]
pub fn prepare_runs(units: JsValue, styles: JsValue) -> Result<JsValue, JsValue> {
    let styles: Vec<Style> = serde_wasm_bindgen::from_value(styles)?;
    let input = serde_wasm_bindgen::from_value(units)?;
    Ok(serde_wasm_bindgen::to_value(&expand(input, &styles))?)
}

fn width_fraction(spans: &[Metrics], line: &Line, width: f64, opts: Options) -> f64 {
    let inner = &spans[..spans.len() - 1];
    let gaps = inner.iter().map(|m| opts.gap(m.gap)).sum::<f64>();
    let pull = inner.iter().map(|m| m.gap).sum::<f64>() - gaps;
    let slack = width + line.optical_start + line.optical_end - line.natural_width + pull;
    if slack >= 0. && matches!(line.break_kind, Break::End | Break::Hard) {
        return 0.;
    }
    let axis = spans
        .iter()
        .map(|m| if slack < 0. { m.compress } else { m.grow })
        .sum::<f64>();
    if axis < 0.001 {
        return 0.;
    }
    let glue = if slack < 0. {
        gaps * opts.shrink
    } else {
        gaps * opts.stretch + inner.iter().map(|m| m.inter).sum::<f64>()
    };
    let em = spans.iter().map(|m| m.em).sum::<f64>()
        + inner
            .iter()
            .filter(|m| m.gap > 0.)
            .map(|m| m.size)
            .sum::<f64>();
    (slack / (axis + glue + opts.tracking * em)).clamp(-1., 1.)
}

#[wasm_bindgen]
pub fn layout_runs(
    units: JsValue,
    styles: JsValue,
    width: f64,
    similarity: f64,
    options: JsValue,
    measured: JsValue,
) -> Result<JsValue, JsValue> {
    let units: Vec<Unit> = serde_wasm_bindgen::from_value(units)?;
    let mut styles: Vec<Style> = serde_wasm_bindgen::from_value(styles)?;
    let mut opts: Options = serde_wasm_bindgen::from_value(options)?;
    if !measured.is_undefined() {
        let advances: Vec<[f64; 6]> = serde_wasm_bindgen::from_value(measured)?;
        if units.len() != advances.len() {
            return Err("Invalid CSS measurements".into());
        }
        let mut metrics = Vec::with_capacity(units.len());
        for (u, [width, gap, hyphen, post_break, first, last]) in units.iter().zip(advances) {
            let Some(index) = u.style else {
                metrics.push(Metrics::default());
                continue;
            };
            let style = styles.get(index).ok_or("Invalid CSS style")?;
            let mut m = Metrics {
                width: width + u.leading + u.trailing,
                gap,
                hyphen,
                post_break,
                em: style.font_size * u.text.chars().count() as f64,
                size: style.font_size,
                wdth: style.stretch,
                ..Metrics::default()
            };
            m.edges(u, opts.optical_margin, first, last);
            metrics.push(m);
        }
        opts.primary_space = metrics.iter().find(|m| m.gap > 0.).map_or(0., |m| m.gap);
        let mut lines = solve(&units, &metrics, width, similarity, opts);
        // The CSS probe measures changes in unbroken word prefixes. At
        // a chosen hyphen the suffix starts a new shaping context.
        for line in &mut lines {
            if line.start > 0 {
                let delta = metrics[line.start - 1].post_break;
                if delta != 0. {
                    metrics[line.start].width += delta;
                    line.fit(&metrics[line.start..line.end], width, line.break_kind, opts);
                }
            }
        }
        return Ok(serde_wasm_bindgen::to_value(&Output {
            lines,
            splits: vec![],
            primary_space: opts.primary_space,
        })?);
    }

    let (units, splits) = expand(units, &styles);
    FONT_REGISTRY.with(|registry| {
        let mut fonts = registry.borrow_mut();
        for style in &mut styles {
            if style.stretch == 100. && opts.hz_min == 0. {
                continue;
            }
            let entry = fonts.get(&style.font).ok_or("Unknown layout font handle")?;
            let font = entry.font.as_ref().ok_or("Invalid layout font")?;
            let (base, min, max) = width_settings(font, style.stretch, opts.hz_min, opts.hz_max);
            style.stretch = base;
            style.limits = (min < max).then_some((min, max));
        }
        let variable = styles.iter().any(|s| s.limits.is_some());
        let mut metrics = measure(&units, &styles, &mut fonts, opts, 0.)?;
        if variable {
            let narrow = measure(&units, &styles, &mut fonts, opts, -1.)?;
            let wide = measure(&units, &styles, &mut fonts, opts, 1.)?;
            for ((m, low), high) in metrics.iter_mut().zip(narrow).zip(wide) {
                m.compress = (m.width - low.width).max(0.);
                m.grow = (high.width - m.width).max(0.);
            }
        }
        opts.primary_space = metrics.iter().find(|m| m.gap > 0.).map_or(0., |m| m.gap);
        let mut lines = solve(&units, &metrics, width, similarity, opts);
        for line in &mut lines {
            let fraction = if variable {
                width_fraction(&metrics[line.start..line.end], line, width, opts)
            } else {
                0.
            };
            let continuation = line.start > 0
                && matches!(
                    units[line.start - 1].opportunity,
                    Break::Hyphen | Break::SoftHyphen
                );
            if fraction != 0. || continuation {
                // Measure the chosen instance. Interpolating advances misses
                // nonlinear axes, changed spaces and cross-boundary kerning.
                let lookahead = (line.end + 1).min(units.len());
                let mut refit = |line: &mut Line, f| -> Result<(), &'static str> {
                    let actual =
                        measure(&units[line.start..lookahead], &styles, &mut fonts, opts, f)?;
                    line.fit(
                        &actual[..line.end - line.start],
                        width,
                        line.break_kind,
                        opts,
                    );
                    Ok(())
                };
                refit(line, fraction)?;
                if line.overfull && variable && fraction > -1. {
                    refit(line, if fraction > 0. { 0. } else { -1. })?;
                }
            }
        }
        Ok(serde_wasm_bindgen::to_value(&Output {
            lines,
            splits,
            primary_space: opts.primary_space,
        })?)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &str) -> Unit {
        Unit {
            text: value.into(),
            style: Some(0),
            gap: false,
            opportunity: Break::None,
            leading: 0.,
            trailing: 0.,
        }
    }

    fn test_style(lang: &str) -> Style {
        Style {
            font: 0,
            font_size: 20.,
            font_weight: 400.,
            stretch: 100.,
            opsz: 20.,
            ital: 0.,
            lang: lang.into(),
            liga: true,
            hyphenate: false,
            nowrap: false,
            limits: None,
        }
    }

    #[test]
    fn thai_word_boundaries_respect_nowrap() {
        let mut style = test_style("th");
        let input = || vec![text("ภาษาไทยภาษาไทย")];
        let (parts, cuts) = expand(input(), std::slice::from_ref(&style));
        assert_eq!(cuts, [(0, 4), (0, 7), (0, 11)]);
        assert!(parts[0].opportunity == Break::Unicode);
        assert!(!east_asian('ภ'));
        style.nowrap = true;
        assert!(expand(input(), &[style]).1.is_empty());
    }

    #[test]
    fn east_asian_boundaries_use_inline_context_and_utf16() {
        let mut style = test_style("ja");
        let input = || vec![text("𠀀文「"), text("日"), text("」本語")];
        let (parts, cuts) = expand(input(), std::slice::from_ref(&style));
        assert_eq!(cuts, [(0, 2), (0, 3), (2, 1), (2, 2)]);
        assert!(parts[0].opportunity == Break::Unicode);
        assert!(parts[2].opportunity == Break::None && parts[3].opportunity == Break::None);
        style.nowrap = true;
        assert!(expand(input(), &[style]).1.is_empty());
    }

    #[test]
    fn optical_edges_use_the_glyph_advance_and_respect_box_edges() {
        let mut unit = text("“Text.");
        let mut m = Metrics {
            width: 48.,
            ..Metrics::default()
        };
        m.edges(&unit, 0.5, 10., 4.);
        assert_eq!((m.start, m.end), (3.25, 1.5));
        unit.leading = 4.;
        unit.trailing = 2.;
        m.edges(&unit, 1., 10., 4.);
        assert_eq!((m.start, m.end), (0., 0.));
    }

    #[test]
    fn tex_integer_badness_and_zero_capacity() {
        assert_eq!(tex_badness(0., 0.), 0.);
        assert_eq!(tex_badness(1., 0.), INF_BAD);
        assert_eq!(tex_badness(50., 100.), 12.);
        assert_eq!(tex_badness(100., 100.), 100.);
        assert_eq!(tex_badness(-200., 100.), 800.);
        assert_eq!(tex_badness(500., 100.), INF_BAD);
    }

    #[test]
    fn pull_preserves_natural_width_and_tracking_stays_bounded() {
        let opts = Options {
            tracking: 0.02,
            last_line_min_width: 0.,
            tex: false,
            stretch: 0.5,
            shrink: 0.2,
            pull: 0.5,
            optical_margin: 0.,
            hz_min: 0.,
            hz_max: 0.,
            primary_space: 4.,
        };
        let spans = [
            Metrics {
                width: 20.,
                gap: 8.,
                em: 40.,
                size: 10.,
                ..Metrics::default()
            },
            Metrics {
                width: 20.,
                em: 50.,
                ..Metrics::default()
            },
        ];
        let mut line = Line::default();
        line.fit(&spans, 60., Break::End, opts);
        assert_eq!(line.natural_width, 48.);
        assert_eq!(line.adjustments, [-2., 0.]);
        assert_eq!(line.adjustment, -2.);
        line.fit(&spans, 40., Break::Space, opts);
        assert_eq!(line.tracking, -0.02);
        assert!(line.overfull);
        assert!((line.adjustment + 5.2).abs() < 1e-7);
    }

    fn words(widths: &[(f64, f64, Break)], target: f64) -> Vec<Line> {
        let units: Vec<_> = widths
            .iter()
            .map(|&(_, gap, opportunity)| Unit {
                text: "word".into(),
                style: Some(0),
                gap: gap > 0.0,
                opportunity,
                leading: 0.,
                trailing: 0.,
            })
            .collect();
        let metrics: Vec<_> = widths
            .iter()
            .map(|&(width, gap, _)| Metrics {
                width,
                gap,
                ..Metrics::default()
            })
            .collect();
        solve(
            &units,
            &metrics,
            target,
            0.0,
            Options {
                tracking: 0.,
                last_line_min_width: 0.,
                tex: false,
                stretch: 0.5,
                shrink: SPACE_SHRINK_RATIO,
                pull: 0.,
                optical_margin: 0.,
                hz_min: 0.,
                hz_max: 0.,
                primary_space: 0.,
            },
        )
    }

    #[test]
    fn line_end_glue_disappears_and_mixed_spaces_share_the_ratio() {
        let lines = words(
            &[
                (20., 4., Break::Space),
                (20., 8., Break::Space),
                (20., 5., Break::Space),
                (50., 0., Break::End),
            ],
            75.,
        );
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].natural_width, 72.);
        assert_eq!(lines[0].gaps, [4., 8., 0.]);
        assert_eq!(lines[0].adjustments, [1., 2., 0.]);
        assert_eq!(lines[1].adjustments, [0.]);
    }

    #[test]
    fn mandatory_breaks_and_nowrap_respect_the_shrink_floor() {
        let lines = words(
            &[
                (30., 5., Break::None),
                (20., 0., Break::Hard),
                (30., 0., Break::End),
            ],
            52.,
        );
        assert_eq!(lines.len(), 2);
        assert!((lines[0].adjustments[0] + lines[0].gaps[0] * SPACE_SHRINK_RATIO).abs() < 1e-7);
        assert!(lines[0].overfull);
        assert_eq!(lines[1].start, 2);
    }
}
