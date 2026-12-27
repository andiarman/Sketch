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
