use std::slice;

// Buffer statis sederhana untuk alokasi & transfer JS <-> WASM tanpa overhead GC
static mut PIXEL_BUF: Vec<u8> = Vec::new();
static mut QUEUE_BUF: Vec<i32> = Vec::new();
static mut FLOAT_BUF: Vec<f32> = Vec::new();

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
        let dt_sec = (((ts_ms - LAST_TS) / 1000.0) as f32).max(1.0 / 480.0);
        LAST_TS = ts_ms;

        let prev_x = if FX_VAL.has_val { FX_VAL.y } else { x };
        let prev_y = if FY_VAL.has_val { FY_VAL.y } else { y };
        let dx = (x - prev_x) / dt_sec;
        let dy = (y - prev_y) / dt_sec;

        let a_d = alpha_fn(1.0, dt_sec);
        let edx = FX_DRV.filter(dx, a_d);
        let edy = FY_DRV.filter(dy, a_d);

        let cx = MIN_CUTOFF + BETA * edx.abs();
        let cy = MIN_CUTOFF + BETA * edy.abs();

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
        for y in 0..h {
            let gy = ((origin_y + y as i32) & 255) as usize;
            let row_off = y * w;
            let g_row = gy * 256;
            for x in 0..w {
                let idx = (row_off + x) * 4;
                let a = buf[idx + 3];
                if a == 0 {
                    continue;
                }
                let gx = ((origin_x + x as i32) & 255) as usize;
                let g = GRAIN_256[g_row + gx] as f32 / 255.0;
                // Modulate alpha by paper tooth: valleys reduce alpha, peaks preserve
                let factor = 1.0 - d * (1.0 - g);
                buf[idx + 3] = ((a as f32) * factor).clamp(0.0, 255.0) as u8;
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
        for y in 0..h {
            let gy = ((origin_y + y as i32) & 255) as usize;
            let row_off = y * w;
            let g_row = gy * 256;
            for x in 0..w {
                let idx = (row_off + x) * 4;
                let a = buf[idx + 3];
                if a == 0 {
                    continue;
                }
                let gx = ((origin_x + x as i32) & 255) as usize;
                let tooth = GRAIN_256[g_row + gx] as f32 / 255.0;
                let contact = ((tooth - threshold) / (1.0 - threshold).max(0.15)).clamp(0.0, 1.0);
                // Preserve subtle paper valley sparkle even at full pressure
                let factor = (1.0 - d) + d * contact * (0.65 + 0.35 * p);
                buf[idx + 3] = ((a as f32) * factor).clamp(0.0, 255.0) as u8;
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
