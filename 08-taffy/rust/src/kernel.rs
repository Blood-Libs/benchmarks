use taffy::prelude::*;

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline]
fn outer_step(h: u64, payload: u64, seed: u64, i: u64) -> u64 {
    h.wrapping_mul(P) ^ (payload ^ seed ^ i)
}

#[inline]
fn quantize_tenth(v: f32) -> u64 {
    let scaled = (v * 10.0_f32).round();
    (scaled as i64) as u64
}

#[inline]
fn read_u8(data: &[u8], pos: &mut usize) -> Option<u8> {
    if *pos >= data.len() {
        return None;
    }
    let v = data[*pos];
    *pos += 1;
    Some(v)
}

#[inline]
fn read_u16(data: &[u8], pos: &mut usize) -> Option<u16> {
    if *pos + 2 > data.len() {
        return None;
    }
    let lo = data[*pos] as u16;
    let hi = data[*pos + 1] as u16;
    *pos += 2;
    Some(lo | (hi << 8))
}

fn decode_display(code: u8) -> Display {
    match code {
        0 => Display::Flex,
        1 => Display::Grid,
        2 => Display::Block,
        3 => Display::FlowRoot,
        _ => Display::Flex,
    }
}

fn decode_flex_dir(code: u8) -> FlexDirection {
    match code {
        0 => FlexDirection::Row,
        1 => FlexDirection::Column,
        2 => FlexDirection::RowReverse,
        3 => FlexDirection::ColumnReverse,
        _ => FlexDirection::Row,
    }
}

fn decode_flex_wrap(code: u8) -> FlexWrap {
    match code {
        0 => FlexWrap::NoWrap,
        1 => FlexWrap::Wrap,
        2 => FlexWrap::WrapReverse,
        _ => FlexWrap::NoWrap,
    }
}

fn decode_align_items(code: u8) -> AlignItems {
    match code {
        1 => AlignItems::START,
        2 => AlignItems::END,
        3 => AlignItems::CENTER,
        4 => AlignItems::STRETCH,
        _ => AlignItems::NORMAL,
    }
}

fn decode_justify_content(code: u8) -> JustifyContent {
    match code {
        1 => JustifyContent::START,
        2 => JustifyContent::END,
        3 => JustifyContent::CENTER,
        4 => JustifyContent::SPACE_BETWEEN,
        5 => JustifyContent::SPACE_AROUND,
        6 => JustifyContent::SPACE_EVENLY,
        _ => JustifyContent::NORMAL,
    }
}

fn decode_align_content(code: u8) -> AlignContent {
    match code {
        1 => AlignContent::START,
        2 => AlignContent::END,
        3 => AlignContent::CENTER,
        4 => AlignContent::STRETCH,
        5 => AlignContent::SPACE_BETWEEN,
        _ => AlignContent::NORMAL,
    }
}

fn decode_dim(kind: u8, val: u16) -> Dimension {
    match kind {
        1 => Dimension::length(val as f32),
        2 => Dimension::percent((val as f32) / 1000.0),
        _ => Dimension::auto(),
    }
}

fn decode_lpa(kind: u8, val: u16) -> LengthPercentageAuto {
    match kind {
        1 => LengthPercentageAuto::length(val as f32),
        2 => LengthPercentageAuto::percent((val as f32) / 1000.0),
        _ => LengthPercentageAuto::auto(),
    }
}

fn decode_track(kind: u8, val: u16) -> GridTemplateComponent<String> {
    let tsf: TrackSizingFunction = match kind {
        1 => TrackSizingFunction::from_length(val as f32),
        2 => TrackSizingFunction::from_fr(val as f32),
        3 => minmax(
            MinTrackSizingFunction::from_length(val as f32),
            MaxTrackSizingFunction::from_fr(1.0_f32),
        ),
        _ => TrackSizingFunction::AUTO,
    };
    GridTemplateComponent::Single(tsf)
}

fn decode_grid_placement(span_n: u8) -> Line<GridPlacement<String>> {
    if span_n == 0 {
        Line {
            start: GridPlacement::Auto,
            end: GridPlacement::Auto,
        }
    } else {
        Line {
            start: GridPlacement::Span(span_n as u16),
            end: GridPlacement::Auto,
        }
    }
}

fn fold_all_layouts(mut h: u64, tree: &TaffyTree<()>, nodes: &[NodeId]) -> Option<u64> {
    for &nid in nodes {
        let l = tree.layout(nid).ok()?;
        h = mix(h, quantize_tenth(l.location.x));
        h = mix(h, quantize_tenth(l.location.y));
        h = mix(h, quantize_tenth(l.size.width));
        h = mix(h, quantize_tenth(l.size.height));
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 8 {
        return REJECTED;
    }
    if &data[0..4] != b"TAF1" {
        return REJECTED;
    }
    let mut pos: usize = 4;
    let Some(node_count_u16) = read_u16(data, &mut pos) else {
        return REJECTED;
    };
    let Some(root_idx_u16) = read_u16(data, &mut pos) else {
        return REJECTED;
    };
    let node_count = node_count_u16 as usize;
    let root_idx = root_idx_u16 as usize;
    if node_count == 0 || root_idx >= node_count {
        return REJECTED;
    }

    let mut tree: TaffyTree<()> = TaffyTree::with_capacity(node_count);
    let mut created: Vec<NodeId> = Vec::with_capacity(node_count);
    let mut child_buf: Vec<NodeId> = Vec::new();

    for i in 0..node_count {
        let Some(disp_c) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(fdir_c) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(fwrap_c) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(ai_c) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(jc_c) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(ac_c) = read_u8(data, &mut pos) else { return REJECTED };

        let Some(wk) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(wv) = read_u16(data, &mut pos) else { return REJECTED };
        let Some(hk) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(hv) = read_u16(data, &mut pos) else { return REJECTED };

        let Some(mnwk) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(mnwv) = read_u16(data, &mut pos) else { return REJECTED };
        let Some(mnhk) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(mnhv) = read_u16(data, &mut pos) else { return REJECTED };

        let Some(mxwk) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(mxwv) = read_u16(data, &mut pos) else { return REJECTED };
        let Some(mxhk) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(mxhv) = read_u16(data, &mut pos) else { return REJECTED };

        let Some(pl) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(pr) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(pt) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(pb) = read_u8(data, &mut pos) else { return REJECTED };

        let Some(ml) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(mr) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(mt) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(mb) = read_u8(data, &mut pos) else { return REJECTED };

        let Some(gx) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(gy) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(fg) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(fs) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(gcs) = read_u8(data, &mut pos) else { return REJECTED };
        let Some(grs) = read_u8(data, &mut pos) else { return REJECTED };

        let Some(col_cnt) = read_u8(data, &mut pos) else { return REJECTED };
        let mut gcols: Vec<GridTemplateComponent<String>> = Vec::with_capacity(col_cnt as usize);
        for _ in 0..col_cnt {
            let Some(tk) = read_u8(data, &mut pos) else { return REJECTED };
            let Some(tv) = read_u16(data, &mut pos) else { return REJECTED };
            gcols.push(decode_track(tk, tv));
        }

        let Some(row_cnt) = read_u8(data, &mut pos) else { return REJECTED };
        let mut grows: Vec<GridTemplateComponent<String>> = Vec::with_capacity(row_cnt as usize);
        for _ in 0..row_cnt {
            let Some(tk) = read_u8(data, &mut pos) else { return REJECTED };
            let Some(tv) = read_u16(data, &mut pos) else { return REJECTED };
            grows.push(decode_track(tk, tv));
        }

        let Some(ch_cnt) = read_u16(data, &mut pos) else { return REJECTED };
        child_buf.clear();
        for _ in 0..ch_cnt {
            let Some(cid_u16) = read_u16(data, &mut pos) else { return REJECTED };
            let cid = cid_u16 as usize;
            if cid >= i {
                return REJECTED;
            }
            child_buf.push(created[cid]);
        }

        let style = Style {
            display: decode_display(disp_c),
            flex_direction: decode_flex_dir(fdir_c),
            flex_wrap: decode_flex_wrap(fwrap_c),
            align_items: decode_align_items(ai_c),
            justify_content: decode_justify_content(jc_c),
            align_content: decode_align_content(ac_c),
            size: Size {
                width: decode_dim(wk, wv),
                height: decode_dim(hk, hv),
            },
            min_size: Size {
                width: decode_lpa(mnwk, mnwv),
                height: decode_lpa(mnhk, mnhv),
            },
            max_size: Size {
                width: decode_lpa(mxwk, mxwv),
                height: decode_lpa(mxhk, mxhv),
            },
            padding: Rect {
                left: LengthPercentage::length(pl as f32),
                right: LengthPercentage::length(pr as f32),
                top: LengthPercentage::length(pt as f32),
                bottom: LengthPercentage::length(pb as f32),
            },
            margin: Rect {
                left: LengthPercentageAuto::length(ml as f32),
                right: LengthPercentageAuto::length(mr as f32),
                top: LengthPercentageAuto::length(mt as f32),
                bottom: LengthPercentageAuto::length(mb as f32),
            },
            gap: Size {
                width: LengthPercentage::length(gx as f32),
                height: LengthPercentage::length(gy as f32),
            },
            flex_grow: fg as f32,
            flex_shrink: fs as f32,
            grid_template_columns: gcols,
            grid_template_rows: grows,
            grid_column: decode_grid_placement(gcs),
            grid_row: decode_grid_placement(grs),
            ..Style::default()
        };

        let nid = if child_buf.is_empty() {
            let Ok(id) = tree.new_leaf(style) else {
                return REJECTED;
            };
            id
        } else {
            let Ok(id) = tree.new_with_children(style, &child_buf) else {
                return REJECTED;
            };
            id
        };
        created.push(nid);
    }

    let root_id = created[root_idx];
    let mut h = FNV0;

    // Viewport 1: Desktop 1440 x 900
    if tree
        .compute_layout(
            root_id,
            Size {
                width: AvailableSpace::Definite(1440.0),
                height: AvailableSpace::Definite(900.0),
            },
        )
        .is_err()
    {
        return REJECTED;
    }
    let Some(h1) = fold_all_layouts(h, &tree, &created) else {
        return REJECTED;
    };
    h = h1;

    // Viewport 2: Mobile 390 x 844
    if tree
        .compute_layout(
            root_id,
            Size {
                width: AvailableSpace::Definite(390.0),
                height: AvailableSpace::Definite(844.0),
            },
        )
        .is_err()
    {
        return REJECTED;
    }
    let Some(h2) = fold_all_layouts(h, &tree, &created) else {
        return REJECTED;
    };
    h = mix(h2, node_count as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = outer_step(h, payload, s, i);
    }
    h
}
