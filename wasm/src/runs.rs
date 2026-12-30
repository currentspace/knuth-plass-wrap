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
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Break {
    None,
    Space,
    Wbr,
    SoftHyphen,
    Hard,
    End,
}

#[derive(Deserialize)]
struct Unit {
    style: Option<usize>,
    text: String,
    gap: bool,
    opportunity: Break,
}

#[derive(Default)]
struct Metrics {
    width: f64,
    gap: f64,
    hyphen: f64,
    missing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    start: usize,
    end: usize,
    natural_width: f64,
    gaps: Vec<f64>,
    ratio: f64,
    missing_glyphs: bool,
    overfull: bool,
}

fn measure(
    units: &[Unit],
    styles: &[Style],
    fonts: &mut HashMap<u32, RegisteredFont>,
) -> Result<Vec<Metrics>, &'static str> {
    let mut result = Vec::with_capacity(units.len());
    // Preparing the variable-axis instance per word is unnecessary for
    // long spans of the same style. Keep one per distinct style instead.
    let mut instances = HashMap::new();
    let mut prefix = String::new();
    let mut prefix_width = 0.0;
    let mut previous = None;
    for unit in units {
        let Some(index) = unit.style else {
            result.push(Metrics::default());
            previous = None;
            continue;
        };
        let style = styles.get(index).ok_or("Unknown run style")?;
        let entry = fonts
            .get_mut(&style.font)
            .ok_or("Unknown layout font handle")?;
        let font = FontRef::new(&entry.data).map_err(|_| "Invalid layout font")?;
        let shaper = entry.shaper.as_ref().ok_or("Invalid shaper")?;
        let instance = instances.entry(index).or_insert_with(|| {
            axis_instance(
                &font,
                style.font_weight,
                style.opsz,
                style.ital,
                style.stretch,
            )
        });
        let mut env = ShapeEnv {
            font_ref: &font,
            shaper_data: shaper,
            shape_cache: &mut entry.shape_cache,
            font_size_px: style.font_size,
            features: &features(style.liga),
            liga: style.liga,
            font_weight: style.font_weight,
            opsz: style.opsz,
            ital: style.ital,
            lang: &style.lang,
            dir: "ltr",
        };
        // A style-neutral inline boundary is not a shaping boundary. Use the
        // change in prefix advance so kerning and ligatures survive links.
        if previous != Some(style) {
            prefix.clear();
            prefix_width = 0.0;
        }
        prefix.push_str(&unit.text);
        let m = env.metrics(Some(instance), &prefix, style.stretch);
        let mut metrics = Metrics {
            width: m.advance - prefix_width,
            missing: m.missing,
            ..Metrics::default()
        };
        if unit.gap {
            let space = env.metrics(Some(instance), " ", style.stretch);
            metrics.gap = space.advance;
            metrics.missing |= space.missing;
        }
        if unit.opportunity == Break::SoftHyphen {
            let hyphen = env.metrics(Some(instance), &format!("{prefix}-"), style.stretch);
            metrics.hyphen = hyphen.advance - m.advance;
            metrics.missing |= hyphen.missing;
        }
        previous = (!unit.gap && unit.opportunity == Break::None).then_some(style);
        prefix_width = m.advance;
        result.push(metrics);
    }
    Ok(result)
}

fn solve(units: &[Unit], metrics: &[Metrics], target: f64, similarity: f64) -> Vec<Line> {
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
                items.push(item(T_BOX, m.width));
            }
            if i == last {
                break;
            }
            if u.gap {
                if u.opportunity == Break::None || Some(i) == last_space {
                    items.push(Item {
                        p: if u.opportunity == Break::None {
                            INF
                        } else {
                            WIDOW_PENALTY
                        },
                        ..item(T_PEN, 0.0)
                    });
                }
                items.push(Item {
                    y: m.gap * 0.5,
                    z: m.gap * SPACE_SHRINK_RATIO,
                    ..item(T_GLUE, m.gap)
                });
            } else if matches!(u.opportunity, Break::SoftHyphen | Break::Wbr) {
                let hyphen = u.opportunity == Break::SoftHyphen;
                items.push(Item {
                    f: u8::from(hyphen),
                    p: if hyphen { HYPHEN_PENALTY } else { 0.0 },
                    ..item(T_PEN, m.hyphen)
                });
            }
        }
        items.push(Item {
            t: T_PEN,
            p: -INF,
            source_end: last + 1,
            ..Item::default()
        });
        let (mut breaks, emergency) = kp_break_internal(&items, target, similarity, 0.0, 0.0);
        if emergency {
            breaks = kp_break_internal(&items, target, similarity, target * 0.5, 0.0).0;
        }
        for b in breaks {
            let end = items[b].source_end;
            let spans = &metrics[begin..end];
            let gaps = spans[..spans.len() - 1].iter().map(|m| m.gap).sum::<f64>();
            // Glue at the line boundary collapses. Only a discretionary
            // penalty (soft hyphen) contributes its width at that boundary.
            let mark = if items[b].t == T_PEN { items[b].w } else { 0.0 };
            let width = spans.iter().map(|m| m.width).sum::<f64>() + gaps + mark;
            let slack = target - width;
            let ratio = if gaps <= 0.0 || (slack >= 0.0 && end == last + 1) {
                0.0
            } else {
                (slack / gaps).max(-SPACE_SHRINK_RATIO)
            };
            let mut widths: Vec<_> = spans.iter().map(|m| m.gap).collect();
            *widths.last_mut().unwrap() = 0.0;
            result.push(Line {
                start: begin,
                end,
                natural_width: width,
                gaps: widths,
                ratio,
                missing_glyphs: spans.iter().any(|m| m.missing),
                overfull: width + ratio * gaps > target + 0.1,
            });
            begin = end;
        }
    }
    result
}

#[wasm_bindgen]
pub fn layout_runs(
    units: JsValue,
    styles: JsValue,
    width: f64,
    similarity: f64,
) -> Result<JsValue, JsValue> {
    let units: Vec<Unit> = serde_wasm_bindgen::from_value(units)?;
    let styles: Vec<Style> = serde_wasm_bindgen::from_value(styles)?;
    let metrics =
        FONT_REGISTRY.with(|registry| measure(&units, &styles, &mut registry.borrow_mut()))?;
    Ok(serde_wasm_bindgen::to_value(&solve(
        &units, &metrics, width, similarity,
    ))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(widths: &[(f64, f64, Break)], target: f64) -> Vec<Line> {
        let units: Vec<_> = widths
            .iter()
            .map(|&(_, gap, opportunity)| Unit {
                text: "word".into(),
                style: Some(0),
                gap: gap > 0.0,
                opportunity,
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
        solve(&units, &metrics, target, 0.0)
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
        assert_eq!(lines[0].ratio, 0.25);
        assert_eq!(lines[1].ratio, 0.);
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
        assert_eq!(lines[0].ratio, -SPACE_SHRINK_RATIO);
        assert!(lines[0].overfull);
        assert_eq!(lines[1].start, 2);
    }
}
