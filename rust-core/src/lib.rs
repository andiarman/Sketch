use std::slice;

// Buffer statis sederhana untuk alokasi & transfer JS <-> WASM tanpa overhead GC
static mut PIXEL_BUF: Vec<u8> = Vec::new();
static mut QUEUE_BUF: Vec<i32> = Vec::new();
static mut FLOAT_BUF: Vec<f32> = Vec::new();
static mut INPUT_FLOAT_BUF: Vec<f32> = Vec::new();

#[no_mangle]
pub extern "C" fn alloc_pixel_buf(len: usize) -> *mut u8 {
    unsafe {
        if PIXEL_BUF.len() < len {
            PIXEL_BUF.resize(len, 0);
        }
        PIXEL_BUF.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn alloc_float_buf(len: usize) -> *mut f32 {
    unsafe {
        if FLOAT_BUF.len() < len {
            FLOAT_BUF.resize(len, 0.0);
        }
        FLOAT_BUF.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn alloc_input_float_buf(len: usize) -> *mut f32 {
    unsafe {
        if INPUT_FLOAT_BUF.len() < len {
            INPUT_FLOAT_BUF.resize(len, 0.0);
        }
        INPUT_FLOAT_BUF.as_mut_ptr()
    }
}

// ============================================================================
// 1. One-Euro Filter 2D (Anti-Jitter 240Hz dalam Rust)
// ============================================================================
struct LowPass {
    has_val: bool,
    y: f32,
    s: f32,
}

impl LowPass {
    const fn new() -> Self {
        Self { has_val: false, y: 0.0, s: 0.0 }
    }
    fn filter(&mut self, val: f32, alpha: f32) -> f32 {
        if !self.has_val {
            self.has_val = true;
            self.s = val;
        } else {
            self.s = alpha * val + (1.0 - alpha) * self.s;
        }
        self.y = val;
        self.s
    }
    fn reset(&mut self) {
        self.has_val = false;
        self.y = 0.0;
        self.s = 0.0;
    }
}

static mut FX_VAL: LowPass = LowPass::new();
static mut FX_DRV: LowPass = LowPass::new();
static mut FY_VAL: LowPass = LowPass::new();
static mut FY_DRV: LowPass = LowPass::new();
static mut LAST_TS: f64 = -1.0;
static mut MIN_CUTOFF: f32 = 1.4;
static mut BETA: f32 = 0.04;

#[no_mangle]
pub extern "C" fn one_euro_set_stabilization(level01: f32) {
    unsafe {
        MIN_CUTOFF = 3.5 - level01 * 2.9;
        BETA = 0.06 - level01 * 0.035;
    }
}

#[no_mangle]
pub extern "C" fn one_euro_reset() {
    unsafe {
        FX_VAL.reset();
        FX_DRV.reset();
        FY_VAL.reset();
        FY_DRV.reset();
        LAST_TS = -1.0;
    }
}

fn alpha_fn(cutoff: f32, dt_sec: f32) -> f32 {
    let tau = 1.0 / (2.0 * core::f32::consts::PI * cutoff);
    1.0 / (1.0 + tau / dt_sec.max(1e-4))
}

#[no_mangle]
pub extern "C" fn one_euro_filter(x: f32, y: f32, ts_ms: f64, out_ptr: *mut f32) {
    unsafe {
        if LAST_TS < 0.0 {
            LAST_TS = ts_ms;
            let fx = FX_VAL.filter(x, 1.0);
            let fy = FY_VAL.filter(y, 1.0);
            let out = slice::from_raw_parts_mut(out_ptr, 2);
            out[0] = fx;
            out[1] = fy;
            return;
        }
        let dt_sec = (((ts_ms - LAST_TS) / 1000.0) as f32).clamp(1.0 / 240.0, 0.05);
        LAST_TS = ts_ms;

        let prev_x = if FX_VAL.has_val { FX_VAL.y } else { x };
        let prev_y = if FY_VAL.has_val { FY_VAL.y } else { y };
        let mut dx = ((x - prev_x) / dt_sec).clamp(-4500.0, 4500.0);
        let mut dy = ((y - prev_y) / dt_sec).clamp(-4500.0, 4500.0);

        if FX_DRV.has_val && dx * FX_DRV.s < 0.0 {
            dx *= 0.3;
        }
        if FY_DRV.has_val && dy * FY_DRV.s < 0.0 {
            dy *= 0.3;
        }

        let a_d = alpha_fn(1.0, dt_sec);
        let edx = FX_DRV.filter(dx, a_d);
        let edy = FY_DRV.filter(dy, a_d);

        let cx = (MIN_CUTOFF + BETA * edx.abs()).min(28.0);
        let cy = (MIN_CUTOFF + BETA * edy.abs()).min(28.0);

        let fx = FX_VAL.filter(x, alpha_fn(cx, dt_sec));
        let fy = FY_VAL.filter(y, alpha_fn(cy, dt_sec));
        let out = slice::from_raw_parts_mut(out_ptr, 2);
        out[0] = fx;
        out[1] = fy;
    }
}

// ============================================================================
// 2. Scanline Flood Fill (Native Speed di Linear Memory WASM)
// ============================================================================
#[inline]
fn color_diff(data: &[u8], idx: usize, sr: u8, sg: u8, sb: u8, sa: u8) -> i32 {
    let dr = (data[idx] as i32 - sr as i32).abs();
    let dg = (data[idx + 1] as i32 - sg as i32).abs();
    let db = (data[idx + 2] as i32 - sb as i32).abs();
    let da = (data[idx + 3] as i32 - sa as i32).abs();
    dr.max(dg).max(db).max(da)
}

#[no_mangle]
pub extern "C" fn flood_fill_rgba(
    ptr: *mut u8,
    width: i32,
    height: i32,
    start_x: i32,
    start_y: i32,
    fr: u8,
    fg: u8,
    fb: u8,
    fa: u8,
    tolerance: i32,
) -> i32 {
    if start_x < 0 || start_y < 0 || start_x >= width || start_y >= height {
        return 0;
    }
    let len = (width * height * 4) as usize;
    let data = unsafe { slice::from_raw_parts_mut(ptr, len) };
    let si = ((start_y * width + start_x) * 4) as usize;
    let (sr, sg, sb, sa) = (data[si], data[si + 1], data[si + 2], data[si + 3]);

    if (sr as i32 - fr as i32).abs() <= 2
        && (sg as i32 - fg as i32).abs() <= 2
        && (sb as i32 - fb as i32).abs() <= 2
        && (sa as i32 - fa as i32).abs() <= 2
    {
        return 0;
    }

    unsafe {
        QUEUE_BUF.clear();
        QUEUE_BUF.push(start_x);
        QUEUE_BUF.push(start_y);

        while QUEUE_BUF.len() >= 2 {
            let y = QUEUE_BUF.pop().unwrap();
            let x = QUEUE_BUF.pop().unwrap();
            if y < 0 || y >= height {
                continue;
            }
            let mut lx = x;
            while lx >= 0 {
                let idx = ((y * width + lx) * 4) as usize;
                if color_diff(data, idx, sr, sg, sb, sa) > tolerance {
                    break;
                }
                lx -= 1;
            }
            lx += 1;

            let mut span_above = false;
            let mut span_below = false;
            let mut cx = lx;
            while cx < width {
                let idx = ((y * width + cx) * 4) as usize;
                if color_diff(data, idx, sr, sg, sb, sa) > tolerance {
                    break;
                }
                data[idx] = fr;
                data[idx + 1] = fg;
                data[idx + 2] = fb;
                data[idx + 3] = fa;

                if y > 0 {
                    let up_idx = (((y - 1) * width + cx) * 4) as usize;
                    let match_up = color_diff(data, up_idx, sr, sg, sb, sa) <= tolerance;
                    if !span_above && match_up {
                        QUEUE_BUF.push(cx);
                        QUEUE_BUF.push(y - 1);
                        span_above = true;
                    } else if span_above && !match_up {
                        span_above = false;
                    }
                }
                if y < height - 1 {
                    let dn_idx = (((y + 1) * width + cx) * 4) as usize;
                    let match_dn = color_diff(data, dn_idx, sr, sg, sb, sa) <= tolerance;
                    if !span_below && match_dn {
                        QUEUE_BUF.push(cx);
                        QUEUE_BUF.push(y + 1);
                        span_below = true;
                    } else if span_below && !match_dn {
                        span_below = false;
                    }
                }
                cx += 1;
            }
        }
    }
    1
}

// ============================================================================
// 3. QuickShape Detector (Garis Lurus vs Lingkaran/Elips dalam Rust)
// ============================================================================
#[no_mangle]
pub extern "C" fn detect_quick_shape_wasm(
    pts_ptr: *const f32,
    count: usize,
    out_ptr: *mut f32,
) -> i32 {
    if count < 6 {
        return 0;
    }
    let pts = unsafe { slice::from_raw_parts(pts_ptr, count * 2) };
    let (fx, fy) = (pts[0], pts[1]);
    let (lx, ly) = (pts[(count - 1) * 2], pts[(count - 1) * 2 + 1]);
    let chord = ((lx - fx).powi(2) + (ly - fy).powi(2)).sqrt();

    let mut total_len = 0.0f32;
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (fx, fx, fy, fy);

    for i in 0..count {
        let x = pts[i * 2];
        let y = pts[i * 2 + 1];
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_y = min_y.min(y);
        max_y = max_y.max(y);
        if i > 0 {
            let px = pts[(i - 1) * 2];
            let py = pts[(i - 1) * 2 + 1];
            total_len += ((x - px).powi(2) + (y - py).powi(2)).sqrt();
        }
    }

    if total_len < 30.0 {
        return 0;
    }

    // 1 = Garis Lurus
    if chord > 25.0 && (total_len / chord) < 1.18 {
        let steps = 20usize;
        let out = unsafe { slice::from_raw_parts_mut(out_ptr, (steps + 1) * 2) };
        for i in 0..=steps {
            let t = i as f32 / steps as f32;
            out[i * 2] = fx + (lx - fx) * t;
            out[i * 2 + 1] = fy + (ly - fy) * t;
        }
        return 1;
    }

    // 2 = Lingkaran / Elips
    let bw = max_x - min_x;
    let bh = max_y - min_y;
    let diag = (bw * bw + bh * bh).sqrt();
    if diag > 40.0 && chord < diag * 0.45 {
        let cx = (min_x + max_x) * 0.5;
        let cy = (min_y + max_y) * 0.5;
        let rx = bw * 0.5;
        let ry = bh * 0.5;
        let is_circle = (rx - ry).abs() / rx.max(ry) < 0.22;
        let frx = if is_circle { (rx + ry) * 0.5 } else { rx };
        let fry = if is_circle { (rx + ry) * 0.5 } else { ry };
        let steps = 48usize;
        let out = unsafe { slice::from_raw_parts_mut(out_ptr, (steps + 1) * 2) };
        for i in 0..=steps {
            let a = (i as f32 / steps as f32) * core::f32::consts::PI * 2.0;
            out[i * 2] = cx + a.cos() * frx;
            out[i * 2 + 1] = cy + a.sin() * fry;
        }
        return 2;
    }

    0
}

// ============================================================================
// 4. World-Space Seamless Paper Grain 256x256 & Wet-Mix Pixel Ops (Rust WASM)
// ============================================================================
static mut GRAIN_256: [u8; 256 * 256] = [0; 256 * 256];
static mut GRAIN_READY: bool = false;

#[inline]
fn hash2d(x: i32, y: i32, period: i32) -> f32 {
    let px = ((x % period) + period) % period;
    let py = ((y % period) + period) % period;
    let mut h = (px as u32).wrapping_mul(374761393).wrapping_add((py as u32).wrapping_mul(668265263));
    h = (h ^ (h >> 13)).wrapping_mul(1274126177);
    ((h ^ (h >> 16)) & 0xffff) as f32 / 65535.0
}

fn value_noise_periodic(x: f32, y: f32, period: i32) -> f32 {
    let xi = x.floor() as i32;
    let yi = y.floor() as i32;
    let fx = x - xi as f32;
    let fy = y - yi as f32;
    let u = fx * fx * (3.0 - 2.0 * fx);
    let v = fy * fy * (3.0 - 2.0 * fy);
    let a = hash2d(xi, yi, period);
    let b = hash2d(xi + 1, yi, period);
    let c = hash2d(xi, yi + 1, period);
    let d = hash2d(xi + 1, yi + 1, period);
    (a * (1.0 - u) + b * u) * (1.0 - v) + (c * (1.0 - u) + d * u) * v
}

fn ensure_grain_256() {
    unsafe {
        if GRAIN_READY {
            return;
        }
        for y in 0..256 {
            for x in 0..256 {
                let fx = x as f32;
                let fy = y as f32;
                let n1 = value_noise_periodic(fx / 16.0, fy / 16.0, 16);
                let n2 = value_noise_periodic(fx / 8.0, fy / 8.0, 32);
                let n3 = value_noise_periodic(fx / 4.0, fy / 4.0, 64);
                let fine = hash2d(x, y, 256);
                let val = (n1 * 0.35 + n2 * 0.30 + n3 * 0.22 + fine * 0.13).clamp(0.0, 1.0);
                GRAIN_256[(y as usize) * 256 + (x as usize)] = (val * 255.0) as u8;
            }
        }
        GRAIN_READY = true;
    }
}

#[no_mangle]
pub extern "C" fn apply_world_grain_rgba(
    ptr: *mut u8,
    width: i32,
    height: i32,
    origin_x: i32,
    origin_y: i32,
    depth01: f32,
) {
    if width <= 0 || height <= 0 || depth01 <= 0.001 {
        return;
    }
    ensure_grain_256();
    let total = (width as usize) * (height as usize) * 4;
    let buf = unsafe { slice::from_raw_parts_mut(ptr, total) };
    let d = depth01.clamp(0.0, 1.0);
    let w = width as usize;
    let h = height as usize;

    unsafe {
        for (y, row) in buf.chunks_exact_mut(w * 4).enumerate() {
            let gy = ((origin_y + y as i32) & 255) as usize;
            let g_row = &GRAIN_256[(gy * 256)..(gy * 256 + 256)];
            for (x, px) in row.chunks_exact_mut(4).enumerate() {
                let a = px[3];
                if a == 0 {
                    continue;
                }
                let gx = ((origin_x + x as i32) & 255) as usize;
                let g = g_row[gx] as f32 / 255.0;
                // Modulate alpha by paper tooth: valleys reduce alpha, peaks preserve
                let factor = 1.0 - d * (1.0 - g);
                px[3] = ((a as f32) * factor).clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// 2026 Graphite Pencil Pressure-Bleed & Paper Heightmap Tooth:
/// Light pressure catches only high paper peaks; heavy pressure bleeds into valleys
/// while preserving micro-tooth sparkle.
#[no_mangle]
pub extern "C" fn apply_pencil_graphite_tooth_rgba(
    ptr: *mut u8,
    width: i32,
    height: i32,
    origin_x: i32,
    origin_y: i32,
    depth01: f32,
    pressure01: f32,
) {
    if width <= 0 || height <= 0 || depth01 <= 0.001 {
        return;
    }
    ensure_grain_256();
    let total = (width as usize) * (height as usize) * 4;
    let buf = unsafe { slice::from_raw_parts_mut(ptr, total) };
    let d = depth01.clamp(0.0, 1.0);
    let p = pressure01.clamp(0.05, 1.0);
    // Higher pressure lowers the heightmap threshold so graphite bleeds into valleys
    let threshold = (1.0 - p) * 0.52 * d;
    let w = width as usize;
    let h = height as usize;

    unsafe {
        let inv_denom = 1.0 / (1.0 - threshold).max(0.15);
        for (y, row) in buf.chunks_exact_mut(w * 4).enumerate() {
            let gy = ((origin_y + y as i32) & 255) as usize;
            let g_row = &GRAIN_256[(gy * 256)..(gy * 256 + 256)];
            for (x, px) in row.chunks_exact_mut(4).enumerate() {
                let a = px[3];
                if a == 0 {
                    continue;
                }
                let gx = ((origin_x + x as i32) & 255) as usize;
                let tooth = g_row[gx] as f32 / 255.0;
                let contact = ((tooth - threshold) * inv_denom).clamp(0.0, 1.0);
                // Preserve subtle paper valley sparkle even at full pressure
                let factor = (1.0 - d) + d * contact * (0.65 + 0.35 * p);
                px[3] = ((a as f32) * factor).clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// 2026 Capillary Ink Bleed & Feathering along paper cellulose fibers:
/// Expands/feathers ink edge pixels anisotropically using GRAIN_256 fiber channels.
#[no_mangle]
pub extern "C" fn apply_ink_bleed_rgba(
    ptr: *mut u8,
    width: i32,
    height: i32,
    origin_x: i32,
    origin_y: i32,
    bleed01: f32,
) {
    if width <= 2 || height <= 2 || bleed01 <= 0.01 {
        return;
    }
    ensure_grain_256();
    let w = width as usize;
    let h = height as usize;
    let total = w * h * 4;
    let buf = unsafe { slice::from_raw_parts_mut(ptr, total) };
    let b = bleed01.clamp(0.0, 1.0);

    unsafe {
        for y in 1..(h - 1) {
            let gy = ((origin_y + y as i32) & 255) as usize;
            let g_row = gy * 256;
            let row = y * w;
            for x in 1..(w - 1) {
                let idx = (row + x) * 4;
                let a = buf[idx + 3];
                let gx = ((origin_x + x as i32) & 255) as usize;
                let fiber = GRAIN_256[g_row + gx] as f32 / 255.0;

                if a == 0 {
                    // Capillary wicking: pull ink from solid neighbor into high-fiber channels
                    if fiber > 0.56 {
                        let na = buf[((row + x - 1) * 4) + 3]
                            .max(buf[((row + x + 1) * 4) + 3])
                            .max(buf[(((y - 1) * w + x) * 4) + 3])
                            .max(buf[(((y + 1) * w + x) * 4) + 3]);
                        if na > 80 {
                            // Copy RGB from whichever neighbor has ink (center-left/right/up/down)
                            let src = if buf[((row + x - 1) * 4) + 3] == na {
                                (row + x - 1) * 4
                            } else if buf[((row + x + 1) * 4) + 3] == na {
                                (row + x + 1) * 4
                            } else if buf[(((y - 1) * w + x) * 4) + 3] == na {
                                ((y - 1) * w + x) * 4
                            } else {
                                ((y + 1) * w + x) * 4
                            };
                            buf[idx] = buf[src];
                            buf[idx + 1] = buf[src + 1];
                            buf[idx + 2] = buf[src + 2];
                            let wick = ((fiber - 0.56) / 0.44) * b * 0.78;
                            buf[idx + 3] = ((na as f32) * wick).clamp(0.0, 220.0) as u8;
                        }
                    }
                } else if a < 245 {
                    // Modulate anti-aliased edge by paper fiber tooth
                    let edge_mod = 1.0 - b * 0.45 * (1.0 - fiber);
                    buf[idx + 3] = ((a as f32) * edge_mod).clamp(0.0, 255.0) as u8;
                }
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn wet_mix_sample_rgba(
    ptr: *const u8,
    width: i32,
    height: i32,
    cx: i32,
    cy: i32,
    radius: i32,
    out_ptr: *mut f32,
) -> i32 {
    if width <= 0 || height <= 0 {
        return 0;
    }
    let total = (width as usize) * (height as usize) * 4;
    let buf = unsafe { slice::from_raw_parts(ptr, total) };
    let r = radius.clamp(1, 24);
    let x0 = (cx - r).max(0);
    let x1 = (cx + r).min(width - 1);
    let y0 = (cy - r).max(0);
    let y1 = (cy + r).min(height - 1);

    let mut sr = 0.0f32;
    let mut sg = 0.0f32;
    let mut sb = 0.0f32;
    let mut sa = 0.0f32;
    let mut count = 0.0f32;

    for y in y0..=y1 {
        let row = (y as usize) * (width as usize);
        for x in x0..=x1 {
            let idx = (row + x as usize) * 4;
            let a = buf[idx + 3] as f32;
            if a > 4.0 {
                sr += (buf[idx] as f32) * a;
                sg += (buf[idx + 1] as f32) * a;
                sb += (buf[idx + 2] as f32) * a;
                sa += a;
                count += 1.0;
            }
        }
    }

    if sa <= 1.0 || count == 0.0 {
        return 0;
    }
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, 4) };
    out[0] = sr / sa;
    out[1] = sg / sa;
    out[2] = sb / sa;
    out[3] = (sa / count) / 255.0;
    1
}

// ============================================================================
// 5. High-Speed Stroke Normalization & Pressure Pipeline (Zero-GC Rust WASM)
//    Input stride = 9 floats: [x, y, ts, pressure, width, height, isPen(0|1), tiltX, tiltY]
// ============================================================================
#[inline]
fn eval_curve_wasm(p: f32, has_curve: i32, c0: f32, c1: f32, c2: f32) -> f32 {
    if has_curve == 0 {
        return p;
    }
    let t = p.clamp(0.0, 1.0);
    let omt = 1.0 - t;
    omt * omt * c0 + 2.0 * omt * t * c1 + t * t * c2
}

#[no_mangle]
pub extern "C" fn normalize_stroke_samples_wasm(
    in_ptr: *const f32,
    count: usize,
    pressure_mode: i32, // 0=auto, 1=velocity, 2=area
    has_curve: i32,
    c0: f32,
    c1: f32,
    c2: f32,
    out_ptr: *mut f32, // stride 3: [pressure, tiltFactor, tiltAngle]
) {
    if count == 0 {
        return;
    }
    let inp = unsafe { slice::from_raw_parts(in_ptr, count * 9) };
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, count * 3) };

    let mut has_pen = false;
    let mut has_stylus_p = false;
    let mut has_area = false;
    for i in 0..count {
        let base = i * 9;
        let p = inp[base + 3];
        let w = inp[base + 4];
        let h = inp[base + 5];
        let is_pen = inp[base + 6] > 0.5;
        if is_pen {
            has_pen = true;
            has_stylus_p = true;
        } else if p > 0.0 && (p - 0.5).abs() > 0.01 {
            has_stylus_p = true;
        }
        if !is_pen && (w > 1.5 || h > 1.5) {
            has_area = true;
        }
    }
    let use_area = pressure_mode == 2 && has_area;
    let mut prev_touch_p = 0.34f32;
    let mut prev_tilt_angle = 0.66f32;

    for i in 0..count {
        let b = i * 9;
        let x = inp[b];
        let y = inp[b + 1];
        let ts = inp[b + 2];
        let raw_p = inp[b + 3];
        let w = inp[b + 4];
        let h = inp[b + 5];
        let tx = inp[b + 7];
        let ty = inp[b + 8];

        let mut pressure = raw_p;
        let mut tilt_factor = 0.0f32;
        let mut tilt_angle = prev_tilt_angle;

        if has_pen {
            let tilt_deg = (tx * tx + ty * ty).sqrt();
            if tilt_deg < 4.0 {
                tilt_factor = 0.0;
                tilt_angle = prev_tilt_angle;
            } else {
                tilt_factor = (tilt_deg / 65.0).min(1.0);
                tilt_angle = ty.atan2(tx);
                prev_tilt_angle = tilt_angle;
            }
            pressure = (raw_p * (1.0 + tilt_factor * 0.3)).clamp(0.04, 1.0);
        } else if use_area {
            let area = w * h;
            let area_p = ((area - 80.0) / 1400.0).clamp(0.08, 1.0);
            pressure = prev_touch_p + (area_p - prev_touch_p) * 0.38;
            prev_touch_p = pressure;
        } else if !has_stylus_p {
            let mut target_p = 0.34f32;
            if i > 0 {
                let pb = (i - 1) * 9;
                let dx = x - inp[pb];
                let dy = y - inp[pb + 1];
                let dist = (dx * dx + dy * dy).sqrt();
                let dt = (ts - inp[pb + 2]).max(4.0);
                let vel = dist / dt;
                let vel_p = (0.86 - vel * 0.24).clamp(0.16, 0.96);
                if pressure_mode == 0 && has_area {
                    let area_p = ((w * h - 80.0) / 1400.0).clamp(0.1, 1.0);
                    target_p = vel_p * 0.65 + area_p * 0.35;
                } else {
                    target_p = vel_p;
                }
            }
            pressure = prev_touch_p + (target_p - prev_touch_p) * 0.36;
            prev_touch_p = pressure;
        }

        pressure = eval_curve_wasm(pressure, has_curve, c0, c1, c2);
        let ob = i * 3;
        out[ob] = pressure;
        out[ob + 1] = tilt_factor;
        out[ob + 2] = tilt_angle;
    }
}

#[no_mangle]
pub extern "C" fn compute_stroke_points_wasm(
    in_ptr: *const f32,
    count: usize,
    pressure_mode: i32,
    size: f32,
    thinning: f32,
    velocity_scale: f32,
    taper_start: f32,
    taper_end: f32,
    min_opacity: f32,
    max_opacity: f32,
    out_ptr: *mut f32, // stride 3: [pressure, radius, opacity]
) {
    if count == 0 {
        return;
    }
    let inp = unsafe { slice::from_raw_parts(in_ptr, count * 9) };
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, count * 3) };

    let base_radius = size * 0.5;
    let max_r = (base_radius * 1.65).max(1.5);
    let mut prev_p = 0.36f32;
    let mut total_dist = 0.0f32;

    // Pass 1: accumulate total_dist in out[i*3] temporarily to avoid heap alloc
    out[0] = 0.0;
    for i in 1..count {
        let b = i * 9;
        let pb = (i - 1) * 9;
        let dx = inp[b] - inp[pb];
        let dy = inp[b + 1] - inp[pb + 1];
        total_dist += (dx * dx + dy * dy).sqrt();
        out[i * 3] = total_dist;
    }

    for i in 0..count {
        let d_start = out[i * 3];
        let d_end = total_dist - d_start;
        let b = i * 9;
        let x = inp[b];
        let y = inp[b + 1];
        let ts = inp[b + 2];
        let p_in = inp[b + 3];
        let w = inp[b + 4];
        let h = inp[b + 5];
        let is_pen = inp[b + 6] > 0.5;
        let tx = inp[b + 7];
        let ty = inp[b + 8];

        let mut vel_p = 0.65f32;
        if i > 0 {
            let pb = (i - 1) * 9;
            let dx = x - inp[pb];
            let dy = y - inp[pb + 1];
            let dist = (dx * dx + dy * dy).sqrt();
            let dt = (ts - inp[pb + 2]).max(1.5);
            let norm_v = (dist / dt / velocity_scale.max(0.01)).clamp(0.0, 1.0);
            let ease = 1.0 - (1.0 - norm_v) * (1.0 - norm_v);
            vel_p = 1.0 - ease;
        }

        let area = w * h;
        let has_area = w > 1.5 || h > 1.5;
        let mut raw_p = vel_p;
        if pressure_mode == 2 && has_area {
            raw_p = ((area - 80.0) / 1400.0).clamp(0.05, 1.0);
        } else if pressure_mode == 0 && has_area {
            let area_p = ((area - 80.0) / 1400.0).clamp(0.1, 1.0);
            raw_p = vel_p * 0.65 + area_p * 0.35;
        }
        if is_pen || (p_in > 0.0 && (p_in - 0.5).abs() > 0.01) {
            raw_p = p_in.max(0.02);
        }

        let smoothed_p = prev_p + (raw_p - prev_p) * 0.32;
        prev_p = smoothed_p;

        let tilt_boost = if is_pen { ((tx * tx + ty * ty).sqrt() / 65.0).min(1.0) } else { 0.0 };
        let mut radius = (base_radius * (0.5 + (smoothed_p - 0.5) * thinning * 1.4) * (1.0 + tilt_boost * 0.55))
            .clamp(0.45, max_r);

        if taper_start > 0.0 && d_start < taper_start {
            let t = (d_start / taper_start).clamp(0.08, 1.0);
            radius *= 1.0 - (1.0 - t) * (1.0 - t);
        }
        if taper_end > 0.0 && total_dist > 6.0 && d_end < taper_end {
            let t = (d_end / taper_end).clamp(0.05, 1.0);
            radius *= 1.0 - (1.0 - t) * (1.0 - t);
        }

        let opacity = min_opacity + (max_opacity - min_opacity) * smoothed_p;
        let ob = i * 3;
        out[ob] = smoothed_p;
        out[ob + 1] = radius;
        out[ob + 2] = opacity;
    }
}

/// Screen-space LOD decimation in Rust WASM for ultra-fast zoom-out rendering.
/// Input stride = 3 floats: [x, y, pressure]. Writes kept indices into out_idx_ptr (u32)
/// and returns count of kept points. Always keeps first and last point.
#[no_mangle]
pub extern "C" fn decimate_stroke_lod_wasm(
    in_ptr: *const f32,
    count: usize,
    min_dist_sq: f32,
    out_idx_ptr: *mut u32,
) -> usize {
    if count == 0 {
        return 0;
    }
    let inp = unsafe { slice::from_raw_parts(in_ptr, count * 3) };
    let out = unsafe { slice::from_raw_parts_mut(out_idx_ptr, count) };
    out[0] = 0;
    if count == 1 {
        return 1;
    }
    let mut kept = 1usize;
    let mut last_x = inp[0];
    let mut last_y = inp[1];
    let mut last_p = inp[2];
    let mut prev_dir_x = 0.0f32;
    let mut prev_dir_y = 0.0f32;
    let mut has_dir = false;

    for i in 1..(count - 1) {
        let b = i * 3;
        let x = inp[b];
        let y = inp[b + 1];
        let p = inp[b + 2];
        let dx = x - last_x;
        let dy = y - last_y;
        let d2 = dx * dx + dy * dy;

        let mut keep = d2 >= min_dist_sq || (p - last_p).abs() >= 0.14;
        if !keep && d2 > 0.25 {
            let inv_d = 1.0 / d2.sqrt();
            let ux = dx * inv_d;
            let uy = dy * inv_d;
            if has_dir {
                // Preserve sharp corners (angle > ~28 deg => dot < 0.88)
                let dot = ux * prev_dir_x + uy * prev_dir_y;
                if dot < 0.88 {
                    keep = true;
                }
            }
        }

        if keep {
            if d2 > 1e-4 {
                let inv_d = 1.0 / d2.sqrt();
                prev_dir_x = dx * inv_d;
                prev_dir_y = dy * inv_d;
                has_dir = true;
            }
            out[kept] = i as u32;
            kept += 1;
            last_x = x;
            last_y = y;
            last_p = p;
        }
    }
    out[kept] = (count - 1) as u32;
    kept + 1
}

// ============================================================================
// 6. 2026 Physical Media Engine: Watercolor Capillary Edge & Oil Impasto Relief
// ============================================================================

/// Simulates Watercolor Capillary Edge Darkening (pigment pinning at drying boundary).
#[no_mangle]
pub extern "C" fn apply_watercolor_capillary_rgba(
    ptr: *mut u8,
    width: i32,
    height: i32,
    strength01: f32,
) {
    if width <= 2 || height <= 2 || strength01 <= 0.01 {
        return;
    }
    let w = width as usize;
    let h = height as usize;
    let buf = unsafe { slice::from_raw_parts_mut(ptr, w * h * 4) };
    let s = strength01.clamp(0.0, 1.0);

    for y in 0..h {
        let yu = y.saturating_sub(1);
        let yd = (y + 1).min(h - 1);
        let row = y * w;
        for x in 0..w {
            let idx = (row + x) * 4;
            let a = buf[idx + 3] as f32;
            if a < 6.0 {
                continue;
            }
            let xl = x.saturating_sub(1);
            let xr = (x + 1).min(w - 1);
            let al = buf[(row + xl) * 4 + 3] as f32;
            let ar = buf[(row + xr) * 4 + 3] as f32;
            let au = buf[(yu * w + x) * 4 + 3] as f32;
            let ad = buf[(yd * w + x) * 4 + 3] as f32;
            let avg_n = (al + ar + au + ad) * 0.25;
            // Peak at outer wet rim where alpha transitions toward 0
            let rim = ((a - avg_n).abs() / 90.0).clamp(0.0, 1.0);
            if rim > 0.04 {
                // Darken in approximate linear light (gamma 2.0) to avoid muddy hue shift on rims
                let dark = (1.0 - rim * s * 0.22).max(0.5);
                let inv_g = dark.sqrt();
                buf[idx] = ((buf[idx] as f32) * inv_g).clamp(0.0, 255.0) as u8;
                buf[idx + 1] = ((buf[idx + 1] as f32) * inv_g).clamp(0.0, 255.0) as u8;
                buf[idx + 2] = ((buf[idx + 2] as f32) * inv_g).clamp(0.0, 255.0) as u8;
                buf[idx + 3] = (a * (1.0 + rim * s * 0.28)).clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// Simulates 3D Oil/Gouache Impasto Relief via Sobel Heightmap Normals & Studio Light.
#[no_mangle]
pub extern "C" fn apply_impasto_relief_rgba(
    ptr: *mut u8,
    width: i32,
    height: i32,
    strength01: f32,
) {
    if width <= 2 || height <= 2 || strength01 <= 0.01 {
        return;
    }
    let w = width as usize;
    let h = height as usize;
    let buf = unsafe { slice::from_raw_parts_mut(ptr, w * h * 4) };
    let s = strength01.clamp(0.0, 1.0);

    // Normalized studio key light from top-left (-0.55, -0.65, 0.52)
    let lx = -0.55f32;
    let ly = -0.65f32;
    let lz = 0.52f32;

    for y in 0..h {
        let yu = y.saturating_sub(1);
        let yd = (y + 1).min(h - 1);
        let row = y * w;
        for x in 0..w {
            let idx = (row + x) * 4;
            let a = buf[idx + 3] as f32;
            if a < 18.0 {
                continue;
            }
            let xl = x.saturating_sub(1);
            let xr = (x + 1).min(w - 1);
            let hl = buf[(row + xl) * 4 + 3] as f32 / 255.0;
            let hr = buf[(row + xr) * 4 + 3] as f32 / 255.0;
            let hu = buf[(yu * w + x) * 4 + 3] as f32 / 255.0;
            let hd = buf[(yd * w + x) * 4 + 3] as f32 / 255.0;

            let dx = (hr - hl) * 2.4 * s;
            let dy = (hd - hu) * 2.4 * s;
            if dx.abs() + dy.abs() < 0.02 {
                continue;
            }
            let inv_len = 1.0 / (dx * dx + dy * dy + 1.0).sqrt();
            let nx = -dx * inv_len;
            let ny = -dy * inv_len;
            let nz = inv_len;
            let ndotl = (nx * lx + ny * ly + nz * lz) - lz;
            let shade = (ndotl * 42.0 * s).clamp(-26.0, 28.0);

            buf[idx] = ((buf[idx] as f32) + shade).clamp(0.0, 255.0) as u8;
            buf[idx + 1] = ((buf[idx + 1] as f32) + shade).clamp(0.0, 255.0) as u8;
            buf[idx + 2] = ((buf[idx + 2] as f32) + shade).clamp(0.0, 255.0) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_decimate_lod_preserves_pressure_peak_and_endpoints() {
        let pts: [f32; 9] = [0.0, 0.0, 0.5, 5.0, 0.0, 0.5, 5.0, 5.0, 0.5];
        let mut out = [0u32; 3];
        let kept = decimate_stroke_lod_wasm(pts.as_ptr(), 3, 100.0, out.as_mut_ptr());
        assert_eq!(kept, 2);
        assert_eq!(out[0], 0);
        assert_eq!(out[1], 2);

        let pts_p: [f32; 9] = [0.0, 0.0, 0.2, 1.0, 0.0, 0.9, 2.0, 0.0, 0.2];
        let kept_p = decimate_stroke_lod_wasm(pts_p.as_ptr(), 3, 100.0, out.as_mut_ptr());
        assert_eq!(kept_p, 3);
        assert_eq!(out, [0, 1, 2]);
    }

    #[test]
    fn test_one_euro_filter_basic() {
        one_euro_reset();
        one_euro_set_stabilization(0.5);
        let mut out = [0.0f32; 2];
        one_euro_filter(10.0, 20.0, 0.0, out.as_mut_ptr());
        assert_eq!(out, [10.0, 20.0]);
        one_euro_filter(12.0, 24.0, 16.0, out.as_mut_ptr());
        assert!(out[0] > 10.0 && out[0] <= 12.0);
        assert!(out[1] > 20.0 && out[1] <= 24.0);
    }

    #[test]
    fn test_flood_fill_bounds() {
        let mut img = vec![255u8; 4 * 4 * 4];
        flood_fill_rgba(img.as_mut_ptr(), 4, 4, 1, 1, 0, 0, 0, 255, 16);
        assert_eq!(&img[0..4], &[0, 0, 0, 255]);
        flood_fill_rgba(img.as_mut_ptr(), 4, 4, -1, 0, 1, 2, 3, 255, 16);
    }

    #[test]
    fn test_capillary_and_impasto_edge_safe() {
        let mut img = vec![0u8; 6 * 6 * 4];
        for y in 1..5 {
            for x in 1..5 {
                let i = (y * 6 + x) * 4;
                img[i] = 200;
                img[i + 1] = 100;
                img[i + 2] = 50;
                img[i + 3] = 220;
            }
        }
        apply_watercolor_capillary_rgba(img.as_mut_ptr(), 6, 6, 0.8);
        apply_impasto_relief_rgba(img.as_mut_ptr(), 6, 6, 0.8);
        // Transparent outer pixels remain completely transparent (no dark fringing)
        assert_eq!(img[3], 0);
        assert_eq!(img[0], 0);
    }

    #[test]
    fn test_wet_mix_transparent_and_solid_edges() {
        let empty = vec![0u8; 4 * 4 * 4];
        let mut out = [0.0f32; 4];
        assert_eq!(wet_mix_sample_rgba(empty.as_ptr(), 4, 4, 2, 2, 2, out.as_mut_ptr()), 0);
        // Pure black solid pixels must not produce NaN
        let mut black = vec![0u8; 4 * 4 * 4];
        for px in black.chunks_exact_mut(4) {
            px[3] = 255;
        }
        assert_eq!(wet_mix_sample_rgba(black.as_ptr(), 4, 4, 2, 2, 2, out.as_mut_ptr()), 1);
        assert!(out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn test_normalize_stroke_tilt_deadzone_and_dt_zero() {
        // 2 pen samples: first nearly vertical (1 deg -> deadzone), second tilted (30 deg)
        let inp: [f32; 18] = [
            0.0, 0.0, 10.0, 0.5, 1.0, 1.0, 1.0, 0.5, 0.5,
            10.0, 0.0, 10.0, 0.6, 1.0, 1.0, 1.0, 30.0, 0.0,
        ];
        let mut out = [0.0f32; 6];
        normalize_stroke_samples_wasm(inp.as_ptr(), 2, 0, 0, 0.0, 0.0, 0.0, out.as_mut_ptr());
        assert_eq!(out[1], 0.0); // deadzone tiltFactor == 0
        assert!((out[2] - 0.66).abs() < 1e-4); // locked to previous azimuth
        assert!(out[4] > 0.4); // 30 deg tilt active
        assert!(out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn test_extreme_zero_one_duplicate_points_all_functions() {
        // 0 points & 1 point & duplicate 0-distance points
        let mut out_idx = [0u32; 4];
        assert_eq!(decimate_stroke_lod_wasm(core::ptr::null(), 0, 4.0, out_idx.as_mut_ptr()), 0);
        let one_pt = [5.0f32, 5.0, 0.5];
        assert_eq!(decimate_stroke_lod_wasm(one_pt.as_ptr(), 1, 4.0, out_idx.as_mut_ptr()), 1);

        let dup_pts: [f32; 27] = [
            10.0, 10.0, 0.0, 0.5, 1.0, 1.0, 0.0, 0.0, 0.0,
            10.0, 10.0, 0.0, 0.5, 1.0, 1.0, 0.0, 0.0, 0.0,
            10.0, 10.0, 0.0, 0.5, 1.0, 1.0, 0.0, 0.0, 0.0,
        ];
        let mut norm_out = [0.0f32; 9];
        normalize_stroke_samples_wasm(dup_pts.as_ptr(), 3, 0, 0, 0.0, 0.0, 0.0, norm_out.as_mut_ptr());
        assert!(norm_out.iter().all(|v| v.is_finite()));

        let mut stroke_out = [0.0f32; 9];
        compute_stroke_points_wasm(
            dup_pts.as_ptr(),
            3,
            0,
            12.0,
            0.5,
            2.0,
            8.0,
            12.0,
            0.2,
            1.0,
            stroke_out.as_mut_ptr(),
        );
        assert!(stroke_out.iter().all(|v| v.is_finite() && *v >= 0.0));

        // QuickShape with 0, 1, and duplicate points must safely return 0 (no shape)
        let mut qs_out = [0.0f32; 8];
        let dup_xy = [1.0f32, 1.0, 1.0, 1.0, 1.0, 1.0];
        assert_eq!(detect_quick_shape_wasm(core::ptr::null(), 0, qs_out.as_mut_ptr()), 0);
        assert_eq!(detect_quick_shape_wasm(dup_xy.as_ptr(), 1, qs_out.as_mut_ptr()), 0);
        assert_eq!(detect_quick_shape_wasm(dup_xy.as_ptr(), 3, qs_out.as_mut_ptr()), 0);
    }

    #[test]
    fn test_grain_tooth_bleed_determinism_and_alpha_edges() {
        // Test alpha=0, alpha=1, alpha=255 and determinism across identical world origins
        let base: [u8; 16] = [
            0, 0, 0, 0,       // transparent black
            255, 255, 255, 1, // alpha = 1 white
            0, 0, 0, 255,     // alpha = 255 black
            255, 255, 255, 255,
        ];
        let mut a = base;
        let mut b = base;
        apply_world_grain_rgba(a.as_mut_ptr(), 2, 2, 128, -64, 0.75);
        apply_world_grain_rgba(b.as_mut_ptr(), 2, 2, 128, -64, 0.75);
        assert_eq!(a, b);
        assert_eq!(a[3], 0); // alpha 0 preserved

        let mut g1 = base;
        let mut g2 = base;
        apply_pencil_graphite_tooth_rgba(g1.as_mut_ptr(), 2, 2, 128, -64, 0.8, 0.5);
        apply_pencil_graphite_tooth_rgba(g2.as_mut_ptr(), 2, 2, 128, -64, 0.8, 0.5);
        assert_eq!(g1, g2);
        assert_eq!(g1[3], 0);

        let mut bleed = vec![0u8; 4 * 4 * 4];
        bleed[(1 * 4 + 1) * 4 + 3] = 255;
        apply_ink_bleed_rgba(bleed.as_mut_ptr(), 4, 4, 0, 0, 0.8);
        assert_eq!(bleed[3], 0); // corner remains clean if not adjacent to ink
    }

    #[test]
    fn test_flood_fill_corner_and_open_canvas() {
        let mut img = vec![0u8; 8 * 8 * 4];
        // Open-area fill at corner (0,0) and opposite corner (7,7)
        let filled = flood_fill_rgba(img.as_mut_ptr(), 8, 8, 0, 0, 255, 0, 0, 255, 10);
        assert_eq!(filled, 1);
        assert_eq!(&img[(7 * 8 + 7) * 4..(7 * 8 + 7) * 4 + 4], &[255, 0, 0, 255]);
    }
}

#[cfg(target_os = "android")]
pub mod android_jni {
    use core::ffi::c_void;
    use super::{one_euro_filter, one_euro_reset, one_euro_set_stabilization};

    #[no_mangle]
    pub extern "C" fn Java_com_andiarman_sketch_SketchNativePlugin_nativeEngineVersion(
        _env: *mut c_void,
        _class: *mut c_void,
    ) -> i32 {
        2026
    }

    #[no_mangle]
    pub extern "C" fn Java_com_andiarman_sketch_SketchNativePlugin_nativeOneEuroSetStabilization(
        _env: *mut c_void,
        _class: *mut c_void,
        level01: f32,
    ) {
        one_euro_set_stabilization(level01);
    }

    #[no_mangle]
    pub extern "C" fn Java_com_andiarman_sketch_SketchNativePlugin_nativeOneEuroReset(
        _env: *mut c_void,
        _class: *mut c_void,
    ) {
        one_euro_reset();
    }

    /// Returns two f32 values packed into a 64-bit jlong: low 32 bits = x, high 32 bits = y.
    #[no_mangle]
    pub extern "C" fn Java_com_andiarman_sketch_SketchNativePlugin_nativeOneEuroFilter(
        _env: *mut c_void,
        _class: *mut c_void,
        x: f32,
        y: f32,
        ts_ms: f64,
    ) -> i64 {
        let mut out = [0.0f32; 2];
        one_euro_filter(x, y, ts_ms, out.as_mut_ptr());
        let x_bits = out[0].to_bits() as u64;
        let y_bits = (out[1].to_bits() as u64) << 32;
        (x_bits | y_bits) as i64
    }
}
