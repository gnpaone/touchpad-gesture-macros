# SPDX-License-Identifier: GPL-3.0-or-later
import math

NUM_POINTS = 64
HALF_DIAGONAL = math.sqrt(2.0) * 0.5


def distance(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def path_length(points):
    if len(points) < 2:
        return 0.0
    total = 0.0
    for i in range(1, len(points)):
        total += distance(points[i - 1], points[i])
    return total


def resample(points, n=NUM_POINTS):
    if not points:
        return []
    if len(points) == 1:
        return [(float(points[0][0]), float(points[0][1]))] * n

    pts = [(float(p[0]), float(p[1])) for p in points]
    total_len = path_length(pts)
    if total_len < 1e-6:
        return [pts[0]] * n

    interval = total_len / (n - 1)
    accum = 0.0
    new_pts = [pts[0]]
    i = 1
    while i < len(pts):
        d = distance(pts[i - 1], pts[i])
        if d > 1e-9 and (accum + d) >= interval:
            t = (interval - accum) / d
            qx = pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0])
            qy = pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1])
            q = (qx, qy)
            new_pts.append(q)
            pts.insert(i, q)
            accum = 0.0
            if len(new_pts) == n:
                break
        else:
            accum += d
        i += 1

    while len(new_pts) < n:
        new_pts.append(pts[-1])
    return new_pts[:n]


def centroid(points):
    n = len(points)
    if n == 0:
        return (0.0, 0.0)
    sx = sum(p[0] for p in points)
    sy = sum(p[1] for p in points)
    return (sx / n, sy / n)


def bounding_box(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    return min_x, min_y, max_x - min_x, max_y - min_y


def rotate_by(points, radians):
    cx, cy = centroid(points)
    cos_a = math.cos(radians)
    sin_a = math.sin(radians)
    out = []
    for x, y in points:
        dx, dy = x - cx, y - cy
        out.append((dx * cos_a - dy * sin_a + cx, dx * sin_a + dy * cos_a + cy))
    return out


def normalize_points(points, n=NUM_POINTS, aspect_x=1.0):
    if len(points) < 2:
        return []
    scaled_input = [(float(p[0]) * aspect_x, float(p[1])) for p in points]
    pts = resample(scaled_input, n)
    _, _, w, h = bounding_box(pts)
    size = max(w, h, 1e-6)
    cx, cy = centroid(pts)
    return [((x - cx) / size, (y - cy) / size) for x, y in pts]


def normalize_for_storage(points, n=NUM_POINTS):
    if len(points) < 2:
        return []
    pts = resample(points, n)
    _, _, w, h = bounding_box(pts)
    size = max(w, h, 1e-6)
    cx, cy = centroid(pts)
    out = []
    for x, y in pts:
        nx = 0.5 + ((x - cx) / size) * 0.8
        ny = 0.5 + ((y - cy) / size) * 0.8
        out.append([round(max(0.0, min(1.0, nx)), 4), round(max(0.0, min(1.0, ny)), 4)])
    return out


def path_distance(pts_a, pts_b):
    if len(pts_a) != len(pts_b) or not pts_a:
        return 1e9
    return sum(distance(a, b) for a, b in zip(pts_a, pts_b)) / len(pts_a)


def signed_area(points):
    n = len(points)
    if n < 3:
        return 0.0
    area = 0.0
    for i in range(n):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % n]
        area += (x1 * y2 - x2 * y1)
    return 0.5 * area


def _is_closed(norm_pts):
    return distance(norm_pts[0], norm_pts[-1]) < 0.42


def _direction_cosine(pts_a, pts_b):
    if _is_closed(pts_a) or _is_closed(pts_b):
        return None
    ax, ay = pts_a[-1][0] - pts_a[0][0], pts_a[-1][1] - pts_a[0][1]
    bx, by = pts_b[-1][0] - pts_b[0][0], pts_b[-1][1] - pts_b[0][1]
    na = math.hypot(ax, ay)
    nb = math.hypot(bx, by)
    if na < 0.1 or nb < 0.1:
        return None
    return (ax * bx + ay * by) / (na * nb)


def similarity_score(candidate_norm, template_norm):
    best_dist = 1e9
    for deg in (-12, -6, 0, 6, 12):
        rad = math.radians(deg)
        rotated = candidate_norm if deg == 0 else rotate_by(candidate_norm, rad)
        d = path_distance(rotated, template_norm)
        d += abs(deg) * 0.002
        if d < best_dist:
            best_dist = d

    score = max(0.0, 1.0 - (best_dist / HALF_DIAGONAL))
    cand_closed = _is_closed(candidate_norm)
    tmpl_closed = _is_closed(template_norm)
    if cand_closed and tmpl_closed:
        area_c = signed_area(candidate_norm)
        area_t = signed_area(template_norm)
        if abs(area_c) > 0.08 and abs(area_t) > 0.08:
            if (area_c > 0) != (area_t > 0):
                score *= 0.35

    cos_sim = _direction_cosine(candidate_norm, template_norm)
    if cos_sim is not None and cos_sim < 0.25:
        score *= max(0.25, 0.5 + 0.5 * cos_sim)

    return round(max(0.0, min(1.0, score)), 4)


def match_gesture(raw_points, gestures, threshold=0.74, aspect_x=1.0):
    if len(raw_points) < 3 or not gestures:
        return None, 0.0

    cand_norm = normalize_points(raw_points, NUM_POINTS, aspect_x=aspect_x)
    if not cand_norm:
        return None, 0.0

    best_gesture = None
    best_score = 0.0

    for gesture in gestures:
        if not gesture.get('enabled', True):
            continue
        samples = gesture.get('samples') or []
        if not samples and gesture.get('points'):
            samples = [gesture['points']]

        for sample in samples:
            if not sample or len(sample) < 2:
                continue
            tmpl_norm = normalize_points(sample, NUM_POINTS, aspect_x=1.0)
            score = similarity_score(cand_norm, tmpl_norm)
            if score > best_score:
                best_score = score
                best_gesture = gesture

    if best_gesture is not None and best_score >= threshold:
        return best_gesture, best_score
    return None, best_score
