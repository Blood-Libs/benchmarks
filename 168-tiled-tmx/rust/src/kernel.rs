use std::io::Cursor;
use std::path::Path;
use std::sync::Arc;

use tiled::{
    ChunkData, Color, DrawOrder, Layer, LayerTileData, LayerType, Loader, ObjectShape,
    ObjectTileData, Orientation, Properties, PropertyValue, RenderOrder, ResourceCache,
    ResourcePath, ResourceReader, Template, TileLayer, Tileset, TilesetLocation,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

struct InMemoryReader<'a>(&'a [u8]);

impl<'a> ResourceReader for InMemoryReader<'a> {
    type Resource = Cursor<&'a [u8]>;
    type Error = std::io::Error;

    fn read_from(&mut self, _path: &Path) -> std::result::Result<Self::Resource, Self::Error> {
        Ok(Cursor::new(self.0))
    }
}

struct NoopCache;

impl ResourceCache for NoopCache {
    fn get_tileset(&self, _path: impl AsRef<ResourcePath>) -> Option<Arc<Tileset>> {
        None
    }
    fn get_template(&self, _path: impl AsRef<ResourcePath>) -> Option<Arc<Template>> {
        None
    }
    fn insert_tileset(&mut self, _path: impl AsRef<ResourcePath>, _tileset: Arc<Tileset>) {}
    fn insert_template(&mut self, _path: impl AsRef<ResourcePath>, _template: Arc<Template>) {}
}

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_f32(h: u64, v: f32) -> u64 {
    let bits = if v == 0.0 { 0u64 } else { v.to_bits() as u64 };
    mix(h, bits)
}

#[inline(always)]
fn color_argb_u32(c: Color) -> u32 {
    ((c.alpha as u32) << 24)
        | ((c.red as u32) << 16)
        | ((c.green as u32) << 8)
        | (c.blue as u32)
}

#[inline(always)]
fn fold_color_opt(h: u64, c: Option<Color>) -> u64 {
    match c {
        None => mix(h, 0),
        Some(col) => mix(mix(h, 1), color_argb_u32(col) as u64),
    }
}

fn fold_prop_val(h: u64, v: &PropertyValue) -> u64 {
    match v {
        PropertyValue::BoolValue(b) => mix(mix(h, 1), if *b { 1 } else { 0 }),
        PropertyValue::IntValue(iv) => mix(mix(h, 2), (*iv as u32) as u64),
        PropertyValue::FloatValue(fv) => fold_f32(mix(h, 3), *fv),
        PropertyValue::ColorValue(c) => mix(mix(h, 4), color_argb_u32(*c) as u64),
        PropertyValue::StringValue(s) => fold_str(mix(h, 5), s),
        PropertyValue::FileValue(s) => fold_str(mix(h, 6), s),
        PropertyValue::ObjectValue(id) => mix(mix(h, 7), *id as u64),
        PropertyValue::ClassValue {
            property_type,
            properties,
        } => {
            let h = fold_str(mix(h, 8), property_type);
            fold_properties(h, properties)
        }
        PropertyValue::ListValue(items) => {
            let mut h = mix(mix(h, 9), items.len() as u64);
            for item in items {
                h = fold_prop_val(h, item);
            }
            h
        }
    }
}

fn fold_properties(mut h: u64, props: &Properties) -> u64 {
    h = mix(h, props.len() as u64);
    if props.is_empty() {
        return h;
    }
    let mut pairs: Vec<(&str, &PropertyValue)> =
        props.iter().map(|(k, v)| (k.as_str(), v)).collect();
    pairs.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    for (k, v) in pairs {
        h = fold_str(h, k);
        h = fold_prop_val(h, v);
    }
    h
}

#[inline(always)]
fn pack_layer_tile(t: &LayerTileData) -> u64 {
    (1u64 << 63)
        | ((t.tileset_index() as u64) << 40)
        | ((t.id() as u64) << 4)
        | (if t.flip_h { 4 } else { 0 })
        | (if t.flip_v { 2 } else { 0 })
        | (if t.flip_d { 1 } else { 0 })
}

#[inline(always)]
fn pack_object_tile(t: Option<&ObjectTileData>) -> u64 {
    match t {
        None => 0,
        Some(ot) => {
            let ts_idx = match ot.tileset_location() {
                TilesetLocation::Map(idx) => *idx as u64,
                TilesetLocation::Template(_) => 0u64,
            };
            (1u64 << 63)
                | (ts_idx << 40)
                | ((ot.id() as u64) << 4)
                | (if ot.flip_h { 4 } else { 0 })
                | (if ot.flip_v { 2 } else { 0 })
                | (if ot.flip_d { 1 } else { 0 })
        }
    }
}

fn orientation_code(o: Orientation) -> u64 {
    match o {
        Orientation::Orthogonal => 0,
        Orientation::Isometric => 1,
        Orientation::Staggered => 2,
        Orientation::Hexagonal => 3,
        Orientation::Oblique => 4,
    }
}

fn renderorder_code(r: RenderOrder) -> u64 {
    match r {
        RenderOrder::RightDown => 0,
        RenderOrder::RightUp => 1,
        RenderOrder::LeftDown => 2,
        RenderOrder::LeftUp => 3,
    }
}

fn fold_layer(mut h: u64, layer: Layer<'_>) -> u64 {
    h = mix(h, layer.id() as u64);
    h = fold_str(h, &layer.name);
    h = mix(h, if layer.visible { 1 } else { 0 });
    h = fold_f32(h, layer.opacity);
    h = fold_f32(h, layer.offset_x);
    h = fold_f32(h, layer.offset_y);
    h = fold_properties(h, &layer.properties);

    match layer.layer_type() {
        LayerType::Tiles(tl) => {
            h = mix(h, 1);
            match tl {
                TileLayer::Finite(fl) => {
                    h = mix(h, 1);
                    let w = fl.width();
                    let ht = fl.height();
                    h = mix(h, w as u64);
                    h = mix(h, ht as u64);
                    for y in 0..(ht as i32) {
                        for x in 0..(w as i32) {
                            let packed = match fl.get_tile_data(x, y) {
                                None => 0u64,
                                Some(td) => pack_layer_tile(td),
                            };
                            h = mix(h, packed);
                        }
                    }
                }
                TileLayer::Infinite(inf) => {
                    h = mix(h, 2);
                    let mut entries: Vec<(i32, i32, u64)> = Vec::new();
                    for ((cx, cy), chunk) in inf.chunk_data() {
                        let bx = cx * ChunkData::WIDTH as i32;
                        let by = cy * ChunkData::HEIGHT as i32;
                        for ly in 0..(ChunkData::HEIGHT as i32) {
                            for lx in 0..(ChunkData::WIDTH as i32) {
                                if let Some(td) = chunk.get_tile_data(lx, ly) {
                                    entries.push((bx + lx, by + ly, pack_layer_tile(td)));
                                }
                            }
                        }
                    }
                    entries.sort_unstable_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
                    h = mix(h, entries.len() as u64);
                    for (x, y, packed) in entries {
                        h = mix(h, (x as u32) as u64);
                        h = mix(h, (y as u32) as u64);
                        h = mix(h, packed);
                    }
                }
            }
        }
        LayerType::Objects(og) => {
            h = mix(h, 2);
            h = fold_color_opt(h, og.colour);
            h = mix(
                h,
                match og.draw_order {
                    DrawOrder::TopDown => 0,
                    DrawOrder::Index => 1,
                },
            );
            let objs = og.objects();
            h = mix(h, objs.len() as u64);
            for obj in objs {
                h = mix(h, obj.id() as u64);
                h = fold_str(h, &obj.name);
                h = fold_str(h, &obj.user_type);
                h = fold_f32(h, obj.x);
                h = fold_f32(h, obj.y);
                h = fold_f32(h, obj.rotation);
                h = mix(h, if obj.visible { 1 } else { 0 });
                let ot = obj.get_tile();
                h = mix(h, pack_object_tile(ot.as_deref()));
                match &obj.shape {
                    ObjectShape::Rect { width, height } => {
                        h = fold_f32(fold_f32(mix(h, 1), *width), *height);
                    }
                    ObjectShape::Ellipse { width, height } => {
                        h = fold_f32(fold_f32(mix(h, 2), *width), *height);
                    }
                    ObjectShape::Point(..) => {
                        h = mix(h, 3);
                    }
                    ObjectShape::Polygon { points } => {
                        h = mix(mix(h, 4), points.len() as u64);
                        for &(px, py) in points {
                            h = fold_f32(fold_f32(h, px), py);
                        }
                    }
                    ObjectShape::Polyline { points } => {
                        h = mix(mix(h, 5), points.len() as u64);
                        for &(px, py) in points {
                            h = fold_f32(fold_f32(h, px), py);
                        }
                    }
                    ObjectShape::Text {
                        width,
                        height,
                        font_family,
                        pixel_size,
                        text,
                        ..
                    } => {
                        h = mix(h, 6);
                        h = fold_f32(h, *width);
                        h = fold_f32(h, *height);
                        h = fold_str(h, font_family);
                        h = mix(h, *pixel_size as u64);
                        h = fold_str(h, text);
                    }
                    ObjectShape::Capsule { width, height } => {
                        h = fold_f32(fold_f32(mix(h, 7), *width), *height);
                    }
                }
                h = fold_properties(h, &obj.properties);
            }
        }
        LayerType::Image(im) => {
            h = mix(h, 3);
            h = mix(h, if im.repeat_x { 1 } else { 0 });
            h = mix(h, if im.repeat_y { 1 } else { 0 });
            match &im.image {
                None => h = mix(h, 0),
                Some(img) => {
                    h = mix(h, 1);
                    h = fold_str(h, img.source.to_str().unwrap_or(""));
                    h = mix(h, (img.width as u32) as u64);
                    h = mix(h, (img.height as u32) as u64);
                }
            }
        }
        LayerType::Group(g) => {
            h = mix(h, 4);
            let sub = g.layers();
            h = mix(h, sub.len() as u64);
            for child in sub {
                h = fold_layer(h, child);
            }
        }
    }
    h
}

fn fold_tmx_map(mut h: u64, blob: &[u8]) -> Option<u64> {
    let mut loader = Loader::with_cache_and_reader(NoopCache, InMemoryReader(blob));
    let m = loader.load_tmx_map("map.tmx").ok()?;

    h = fold_str(h, m.version());
    h = mix(h, orientation_code(m.orientation));
    h = mix(h, renderorder_code(m.render_order));
    h = mix(h, m.width as u64);
    h = mix(h, m.height as u64);
    h = mix(h, m.tile_width as u64);
    h = mix(h, m.tile_height as u64);
    h = mix(h, if m.infinite() { 1 } else { 0 });
    h = fold_color_opt(h, m.background_color);
    h = fold_properties(h, &m.properties);

    let tilesets = m.tilesets();
    h = mix(h, tilesets.len() as u64);
    for ts in tilesets {
        h = fold_str(h, &ts.name);
        h = mix(h, ts.tile_width as u64);
        h = mix(h, ts.tile_height as u64);
        h = mix(h, ts.spacing as u64);
        h = mix(h, ts.margin as u64);
        h = mix(h, ts.tilecount as u64);
        h = mix(h, ts.columns as u64);
        match &ts.image {
            None => h = mix(h, 0),
            Some(img) => {
                h = mix(h, 1);
                h = fold_str(h, img.source.to_str().unwrap_or(""));
                h = mix(h, (img.width as u32) as u64);
                h = mix(h, (img.height as u32) as u64);
            }
        }
        h = fold_properties(h, &ts.properties);

        let mut explicit_count: u64 = 0;
        for (_tid, tile) in ts.tiles() {
            if tile.animation.is_some() || tile.collision.is_some() || !tile.properties.is_empty() {
                explicit_count += 1;
            }
        }
        h = mix(h, explicit_count);
        for (tid, tile) in ts.tiles() {
            if tile.animation.is_some() || tile.collision.is_some() || !tile.properties.is_empty() {
                h = mix(h, tid as u64);
                match &tile.animation {
                    None => h = mix(h, 0),
                    Some(frames) => {
                        h = mix(mix(h, 1), frames.len() as u64);
                        for f in frames {
                            h = mix(mix(h, f.tile_id as u64), f.duration as u64);
                        }
                    }
                }
                match &tile.collision {
                    None => h = mix(h, 0),
                    Some(col) => h = mix(mix(h, 1), col.object_data().len() as u64),
                }
                h = fold_properties(h, &tile.properties);
            }
        }
    }

    let layers = m.layers();
    h = mix(h, layers.len() as u64);
    for layer in layers {
        h = fold_layer(h, layer);
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut map_count: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen =
            u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, blen as u64);
        h = match fold_tmx_map(h, blob) {
            Some(v) => v,
            None => return REJECTED,
        };
        map_count += 1;
    }

    if map_count == 0 {
        return REJECTED;
    }
    h = mix(h, map_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
