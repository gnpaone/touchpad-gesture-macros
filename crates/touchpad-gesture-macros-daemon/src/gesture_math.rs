// SPDX-License-Identifier: GPL-3.0-or-later

//! Orientation-aware $1 unistroke gesture recognizer.

pub const NUM_POINTS: usize = 64;
const HALF_DIAGONAL: f64 = std::f64::consts::SQRT_2 * 0.5;

#[derive(Debug, Clone)]
pub struct GestureTemplate {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub samples: Vec<Vec<[f64; 2]>>,
}

#[inline]
pub fn distance(a: (f64, f64), b: (f64, f64)) -> f64 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

pub fn path_length(points: &[(f64, f64)]) -> f64 {
    if points.len() < 2 {
        return 0.0;
    }
    points.windows(2).map(|w| distance(w[0], w[1])).sum()
}

pub fn resample(points: &[(f64, f64)], n: usize) -> Vec<(f64, f64)> {
    if points.is_empty() || n == 0 {
        return Vec::new();
    }
    if points.len() == 1 {
        return vec![points[0]; n];
    }

    let mut pts = points.to_vec();
    let total_len = path_length(&pts);
    if total_len < 1e-6 {
        return vec![pts[0]; n];
    }

    let interval = total_len / (n - 1) as f64;
    let mut accum = 0.0;
    let mut new_pts = Vec::with_capacity(n);
    new_pts.push(pts[0]);

    let mut i = 1usize;
    while i < pts.len() {
        let d = distance(pts[i - 1], pts[i]);
        if d > 1e-9 && (accum + d) >= interval {
            let t = (interval - accum) / d;
            let q = (
                pts[i - 1].0 + t * (pts[i].0 - pts[i - 1].0),
                pts[i - 1].1 + t * (pts[i].1 - pts[i - 1].1),
            );
            new_pts.push(q);
            pts.insert(i, q);
            accum = 0.0;
            if new_pts.len() == n {
                break;
            }
        } else {
            accum += d;
        }
        i += 1;
    }

    let last = *pts.last().unwrap();
    while new_pts.len() < n {
        new_pts.push(last);
    }
    new_pts.truncate(n);
    new_pts
}

pub fn centroid(points: &[(f64, f64)]) -> (f64, f64) {
    if points.is_empty() {
        return (0.0, 0.0);
    }
    let n = points.len() as f64;
    let (sx, sy) = points
        .iter()
        .fold((0.0, 0.0), |(ax, ay), &(x, y)| (ax + x, ay + y));
    (sx / n, sy / n)
}

pub fn bounding_box(points: &[(f64, f64)]) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &(x, y) in points {
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_y = min_y.min(y);
        max_y = max_y.max(y);
    }
    (min_x, min_y, max_x - min_x, max_y - min_y)
}

pub fn rotate_by(points: &[(f64, f64)], radians: f64) -> Vec<(f64, f64)> {
    let (cx, cy) = centroid(points);
    let cos_a = radians.cos();
    let sin_a = radians.sin();
    points
        .iter()
        .map(|&(x, y)| {
            let dx = x - cx;
            let dy = y - cy;
            (dx * cos_a - dy * sin_a + cx, dx * sin_a + dy * cos_a + cy)
        })
        .collect()
}

pub fn normalize_points(points: &[(f64, f64)], n: usize, aspect_x: f64) -> Vec<(f64, f64)> {
    if points.len() < 2 {
        return Vec::new();
    }
    let scaled: Vec<(f64, f64)> = points.iter().map(|&(x, y)| (x * aspect_x, y)).collect();
    let pts = resample(&scaled, n);
    let (_, _, w, h) = bounding_box(&pts);
    let size = w.max(h).max(1e-6);
    let (cx, cy) = centroid(&pts);
    pts.into_iter()
        .map(|(x, y)| ((x - cx) / size, (y - cy) / size))
        .collect()
}

pub fn normalize_for_storage(points: &[(f64, f64)], n: usize) -> Vec<[f64; 2]> {
    if points.len() < 2 {
        return Vec::new();
    }
    let pts = resample(points, n);
    let (_, _, w, h) = bounding_box(&pts);
    let size = w.max(h).max(1e-6);
    let (cx, cy) = centroid(&pts);
    pts.into_iter()
        .map(|(x, y)| {
            let nx = (0.5 + ((x - cx) / size) * 0.8).clamp(0.0, 1.0);
            let ny = (0.5 + ((y - cy) / size) * 0.8).clamp(0.0, 1.0);
            [round4(nx), round4(ny)]
        })
        .collect()
}

#[inline]
pub fn round4(val: f64) -> f64 {
    (val * 10_000.0).round() / 10_000.0
}

pub fn path_distance(pts_a: &[(f64, f64)], pts_b: &[(f64, f64)]) -> f64 {
    if pts_a.len() != pts_b.len() || pts_a.is_empty() {
        return 1e9;
    }
    pts_a
        .iter()
        .zip(pts_b.iter())
        .map(|(&a, &b)| distance(a, b))
        .sum::<f64>()
        / pts_a.len() as f64
}

pub fn signed_area(points: &[(f64, f64)]) -> f64 {
    let n = points.len();
    if n < 3 {
        return 0.0;
    }
    let mut area = 0.0;
    for i in 0..n {
        let (x1, y1) = points[i];
        let (x2, y2) = points[(i + 1) % n];
        area += x1 * y2 - x2 * y1;
    }
    0.5 * area
}

fn is_closed(norm_pts: &[(f64, f64)]) -> bool {
    norm_pts.len() >= 2 && distance(norm_pts[0], norm_pts[norm_pts.len() - 1]) < 0.42
}

fn direction_cosine(pts_a: &[(f64, f64)], pts_b: &[(f64, f64)]) -> Option<f64> {
    if is_closed(pts_a) || is_closed(pts_b) {
        return None;
    }
    let (a0, a1) = (pts_a[0], pts_a[pts_a.len() - 1]);
    let (b0, b1) = (pts_b[0], pts_b[pts_b.len() - 1]);
    let (ax, ay) = (a1.0 - a0.0, a1.1 - a0.1);
    let (bx, by) = (b1.0 - b0.0, b1.1 - b0.1);
    let na = ax.hypot(ay);
    let nb = bx.hypot(by);
    if na < 0.1 || nb < 0.1 {
        return None;
    }
    Some((ax * bx + ay * by) / (na * nb))
}

pub fn similarity_score(candidate_norm: &[(f64, f64)], template_norm: &[(f64, f64)]) -> f64 {
    let mut best_dist = 1e9_f64;
    for deg in [-12_i32, -6, 0, 6, 12] {
        let d = if deg == 0 {
            path_distance(candidate_norm, template_norm)
        } else {
            let rotated = rotate_by(candidate_norm, (deg as f64).to_radians());
            path_distance(&rotated, template_norm)
        } + (deg.abs() as f64) * 0.002;
        if d < best_dist {
            best_dist = d;
        }
    }

    let mut score = (1.0 - (best_dist / HALF_DIAGONAL)).max(0.0);
    if is_closed(candidate_norm) && is_closed(template_norm) {
        let area_c = signed_area(candidate_norm);
        let area_t = signed_area(template_norm);
        if area_c.abs() > 0.08 && area_t.abs() > 0.08 && (area_c > 0.0) != (area_t > 0.0) {
            score *= 0.35;
        }
    }

    if let Some(cos_sim) = direction_cosine(candidate_norm, template_norm) {
        if cos_sim < 0.25 {
            score *= (0.5 + 0.5 * cos_sim).max(0.25);
        }
    }

    round4(score.clamp(0.0, 1.0))
}

pub fn match_gesture<'a>(
    raw_points: &[(f64, f64)],
    gestures: &'a [GestureTemplate],
    threshold: f64,
    aspect_x: f64,
) -> (Option<&'a GestureTemplate>, f64) {
    if raw_points.len() < 3 || gestures.is_empty() {
        return (None, 0.0);
    }

    let cand_norm = normalize_points(raw_points, NUM_POINTS, aspect_x);
    if cand_norm.is_empty() {
        return (None, 0.0);
    }

    let mut best_gesture: Option<&'a GestureTemplate> = None;
    let mut best_score = 0.0_f64;

    for gesture in gestures {
        if !gesture.enabled {
            continue;
        }
        for sample in &gesture.samples {
            if sample.len() < 2 {
                continue;
            }
            let sample_tuples: Vec<(f64, f64)> = sample.iter().map(|p| (p[0], p[1])).collect();
            let tmpl_norm = normalize_points(&sample_tuples, NUM_POINTS, 1.0);
            let score = similarity_score(&cand_norm, &tmpl_norm);
            if score > best_score {
                best_score = score;
                best_gesture = Some(gesture);
            }
        }
    }

    if best_score >= threshold {
        (best_gesture, best_score)
    } else {
        (None, best_score)
    }
}
