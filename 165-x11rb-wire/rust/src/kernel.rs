use x11rb_protocol::protocol::{xproto, Event, Request};
use x11rb_protocol::x11_utils::{
    parse_request_header, BigRequests, ExtInfoProvider, ExtensionInformation, TryParse,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

struct EmptyExtProvider;

impl ExtInfoProvider for EmptyExtProvider {
    fn get_from_major_opcode(&self, _: u8) -> Option<(&str, ExtensionInformation)> {
        None
    }
    fn get_from_event_code(&self, _: u8) -> Option<(&str, ExtensionInformation)> {
        None
    }
    fn get_from_error_code(&self, _: u8) -> Option<(&str, ExtensionInformation)> {
        None
    }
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
fn b2u(v: bool) -> u64 {
    if v { 1 } else { 0 }
}

fn fold_setup(mut h: u64, blob: &[u8]) -> Option<u64> {
    let (s, _) = xproto::Setup::try_parse(blob).ok()?;
    h = mix(h, s.status as u64);
    h = mix(h, s.protocol_major_version as u64);
    h = mix(h, s.protocol_minor_version as u64);
    h = mix(h, s.release_number as u64);
    h = mix(h, s.resource_id_base as u64);
    h = mix(h, s.resource_id_mask as u64);
    h = mix(h, s.motion_buffer_size as u64);
    h = mix(h, s.maximum_request_length as u64);
    h = mix(h, u32::from(s.image_byte_order) as u64);
    h = mix(h, u32::from(s.bitmap_format_bit_order) as u64);
    h = mix(h, s.bitmap_format_scanline_unit as u64);
    h = mix(h, s.bitmap_format_scanline_pad as u64);
    h = mix(h, s.min_keycode as u64);
    h = mix(h, s.max_keycode as u64);
    h = mix(h, s.vendor.len() as u64);
    h = fold_bytes(h, &s.vendor);

    for f in &s.pixmap_formats {
        h = mix(h, f.depth as u64);
        h = mix(h, f.bits_per_pixel as u64);
        h = mix(h, f.scanline_pad as u64);
    }
    h = mix(h, s.pixmap_formats.len() as u64);

    for scr in &s.roots {
        h = mix(h, scr.root as u64);
        h = mix(h, scr.default_colormap as u64);
        h = mix(h, scr.white_pixel as u64);
        h = mix(h, scr.black_pixel as u64);
        h = mix(h, u32::from(scr.current_input_masks) as u64);
        h = mix(h, scr.width_in_pixels as u64);
        h = mix(h, scr.height_in_pixels as u64);
        h = mix(h, scr.width_in_millimeters as u64);
        h = mix(h, scr.height_in_millimeters as u64);
        h = mix(h, scr.min_installed_maps as u64);
        h = mix(h, scr.max_installed_maps as u64);
        h = mix(h, scr.root_visual as u64);
        h = mix(h, u32::from(scr.backing_stores) as u64);
        h = mix(h, b2u(scr.save_unders));
        h = mix(h, scr.root_depth as u64);

        for dep in &scr.allowed_depths {
            h = mix(h, dep.depth as u64);
            for vis in &dep.visuals {
                h = mix(h, vis.visual_id as u64);
                h = mix(h, u32::from(vis.class) as u64);
                h = mix(h, vis.bits_per_rgb_value as u64);
                h = mix(h, vis.colormap_entries as u64);
                h = mix(h, vis.red_mask as u64);
                h = mix(h, vis.green_mask as u64);
                h = mix(h, vis.blue_mask as u64);
            }
            h = mix(h, dep.visuals.len() as u64);
        }
        h = mix(h, scr.allowed_depths.len() as u64);
    }
    Some(mix(h, s.roots.len() as u64))
}

fn fold_event(mut h: u64, blob: &[u8]) -> Option<u64> {
    let ev = Event::parse(blob, &EmptyExtProvider).ok()?;
    match ev {
        Event::KeyPress(e) | Event::KeyRelease(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.detail as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.time as u64);
            h = mix(h, e.root as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.child as u64);
            h = mix(h, (e.root_x as u16) as u64);
            h = mix(h, (e.root_y as u16) as u64);
            h = mix(h, (e.event_x as u16) as u64);
            h = mix(h, (e.event_y as u16) as u64);
            h = mix(h, u32::from(e.state) as u64);
            Some(mix(h, b2u(e.same_screen)))
        }
        Event::ButtonPress(e) | Event::ButtonRelease(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.detail as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.time as u64);
            h = mix(h, e.root as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.child as u64);
            h = mix(h, (e.root_x as u16) as u64);
            h = mix(h, (e.root_y as u16) as u64);
            h = mix(h, (e.event_x as u16) as u64);
            h = mix(h, (e.event_y as u16) as u64);
            h = mix(h, u32::from(e.state) as u64);
            Some(mix(h, b2u(e.same_screen)))
        }
        Event::MotionNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, u32::from(e.detail) as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.time as u64);
            h = mix(h, e.root as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.child as u64);
            h = mix(h, (e.root_x as u16) as u64);
            h = mix(h, (e.root_y as u16) as u64);
            h = mix(h, (e.event_x as u16) as u64);
            h = mix(h, (e.event_y as u16) as u64);
            h = mix(h, u32::from(e.state) as u64);
            Some(mix(h, b2u(e.same_screen)))
        }
        Event::EnterNotify(e) | Event::LeaveNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, u32::from(e.detail) as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.time as u64);
            h = mix(h, e.root as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.child as u64);
            h = mix(h, (e.root_x as u16) as u64);
            h = mix(h, (e.root_y as u16) as u64);
            h = mix(h, (e.event_x as u16) as u64);
            h = mix(h, (e.event_y as u16) as u64);
            h = mix(h, u32::from(e.state) as u64);
            h = mix(h, u32::from(e.mode) as u64);
            Some(mix(h, e.same_screen_focus as u64))
        }
        Event::FocusIn(e) | Event::FocusOut(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, u32::from(e.detail) as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            Some(mix(h, u32::from(e.mode) as u64))
        }
        Event::KeymapNotify(e) => {
            h = mix(h, e.response_type as u64);
            Some(fold_bytes(h, &e.keys))
        }
        Event::Expose(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.x as u64);
            h = mix(h, e.y as u64);
            h = mix(h, e.width as u64);
            h = mix(h, e.height as u64);
            Some(mix(h, e.count as u64))
        }
        Event::GraphicsExposure(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.drawable as u64);
            h = mix(h, e.x as u64);
            h = mix(h, e.y as u64);
            h = mix(h, e.width as u64);
            h = mix(h, e.height as u64);
            h = mix(h, e.minor_opcode as u64);
            h = mix(h, e.count as u64);
            Some(mix(h, e.major_opcode as u64))
        }
        Event::NoExposure(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.drawable as u64);
            h = mix(h, e.minor_opcode as u64);
            Some(mix(h, e.major_opcode as u64))
        }
        Event::VisibilityNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.window as u64);
            Some(mix(h, u32::from(e.state) as u64))
        }
        Event::CreateNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.parent as u64);
            h = mix(h, e.window as u64);
            h = mix(h, (e.x as u16) as u64);
            h = mix(h, (e.y as u16) as u64);
            h = mix(h, e.width as u64);
            h = mix(h, e.height as u64);
            h = mix(h, e.border_width as u64);
            Some(mix(h, b2u(e.override_redirect)))
        }
        Event::DestroyNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            Some(mix(h, e.window as u64))
        }
        Event::UnmapNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.window as u64);
            Some(mix(h, b2u(e.from_configure)))
        }
        Event::MapNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.window as u64);
            Some(mix(h, b2u(e.override_redirect)))
        }
        Event::MapRequest(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.parent as u64);
            Some(mix(h, e.window as u64))
        }
        Event::ReparentNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.parent as u64);
            h = mix(h, (e.x as u16) as u64);
            h = mix(h, (e.y as u16) as u64);
            Some(mix(h, b2u(e.override_redirect)))
        }
        Event::ConfigureNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.above_sibling as u64);
            h = mix(h, (e.x as u16) as u64);
            h = mix(h, (e.y as u16) as u64);
            h = mix(h, e.width as u64);
            h = mix(h, e.height as u64);
            h = mix(h, e.border_width as u64);
            Some(mix(h, b2u(e.override_redirect)))
        }
        Event::ConfigureRequest(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, u32::from(e.stack_mode) as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.parent as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.sibling as u64);
            h = mix(h, (e.x as u16) as u64);
            h = mix(h, (e.y as u16) as u64);
            h = mix(h, e.width as u64);
            h = mix(h, e.height as u64);
            h = mix(h, e.border_width as u64);
            Some(mix(h, u32::from(e.value_mask) as u64))
        }
        Event::GravityNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.window as u64);
            h = mix(h, (e.x as u16) as u64);
            Some(mix(h, (e.y as u16) as u64))
        }
        Event::ResizeRequest(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.width as u64);
            Some(mix(h, e.height as u64))
        }
        Event::CirculateNotify(e) | Event::CirculateRequest(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.event as u64);
            h = mix(h, e.window as u64);
            Some(mix(h, u32::from(e.place) as u64))
        }
        Event::PropertyNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.atom as u64);
            h = mix(h, e.time as u64);
            Some(mix(h, u32::from(e.state) as u64))
        }
        Event::SelectionClear(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.time as u64);
            h = mix(h, e.owner as u64);
            Some(mix(h, e.selection as u64))
        }
        Event::SelectionRequest(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.time as u64);
            h = mix(h, e.owner as u64);
            h = mix(h, e.requestor as u64);
            h = mix(h, e.selection as u64);
            h = mix(h, e.target as u64);
            Some(mix(h, e.property as u64))
        }
        Event::SelectionNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.time as u64);
            h = mix(h, e.requestor as u64);
            h = mix(h, e.selection as u64);
            h = mix(h, e.target as u64);
            Some(mix(h, e.property as u64))
        }
        Event::ColormapNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.colormap as u64);
            h = mix(h, b2u(e.new));
            Some(mix(h, u32::from(e.state) as u64))
        }
        Event::ClientMessage(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.format as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.window as u64);
            h = mix(h, e.type_ as u64);
            match e.format {
                8 => Some(fold_bytes(h, &e.data.as_data8())),
                16 => {
                    for v in e.data.as_data16() {
                        h = mix(h, v as u64);
                    }
                    Some(h)
                }
                32 => {
                    for v in e.data.as_data32() {
                        h = mix(h, v as u64);
                    }
                    Some(h)
                }
                _ => None,
            }
        }
        Event::MappingNotify(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, u32::from(e.request) as u64);
            h = mix(h, e.first_keycode as u64);
            Some(mix(h, e.count as u64))
        }
        Event::GeGeneric(e) => {
            h = mix(h, e.response_type as u64);
            h = mix(h, e.extension as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.length as u64);
            Some(mix(h, e.event_type as u64))
        }
        Event::Unknown(raw) if !raw.is_empty() && (raw[0] & 0x7f) == xproto::GE_GENERIC_EVENT => {
            let (e, _) = xproto::GeGenericEvent::try_parse(&raw).ok()?;
            h = mix(h, e.response_type as u64);
            h = mix(h, e.extension as u64);
            h = mix(h, e.sequence as u64);
            h = mix(h, e.length as u64);
            Some(mix(h, e.event_type as u64))
        }
        _ => None,
    }
}

fn fold_error(mut h: u64, blob: &[u8]) -> Option<u64> {
    let Event::Error(e) = Event::parse(blob, &EmptyExtProvider).ok()? else {
        return None;
    };
    h = mix(h, e.error_code as u64);
    h = mix(h, e.sequence as u64);
    h = mix(h, e.bad_value as u64);
    h = mix(h, e.minor_opcode as u64);
    Some(mix(h, e.major_opcode as u64))
}

fn fold_reply(mut h: u64, sub: u8, blob: &[u8]) -> Option<u64> {
    match sub {
        1 => {
            let (r, _) = xproto::GetGeometryReply::try_parse(blob).ok()?;
            h = mix(h, r.depth as u64);
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            h = mix(h, r.root as u64);
            h = mix(h, (r.x as u16) as u64);
            h = mix(h, (r.y as u16) as u64);
            h = mix(h, r.width as u64);
            h = mix(h, r.height as u64);
            Some(mix(h, r.border_width as u64))
        }
        2 => {
            let (r, _) = xproto::GetWindowAttributesReply::try_parse(blob).ok()?;
            h = mix(h, u32::from(r.backing_store) as u64);
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            h = mix(h, r.visual as u64);
            h = mix(h, u32::from(r.class) as u64);
            h = mix(h, u32::from(r.bit_gravity) as u64);
            h = mix(h, u32::from(r.win_gravity) as u64);
            h = mix(h, r.backing_planes as u64);
            h = mix(h, r.backing_pixel as u64);
            h = mix(h, b2u(r.save_under));
            h = mix(h, b2u(r.map_is_installed));
            h = mix(h, u32::from(r.map_state) as u64);
            h = mix(h, b2u(r.override_redirect));
            h = mix(h, r.colormap as u64);
            h = mix(h, u32::from(r.all_event_masks) as u64);
            h = mix(h, u32::from(r.your_event_mask) as u64);
            Some(mix(h, u32::from(r.do_not_propagate_mask) as u64))
        }
        3 => {
            let (r, _) = xproto::QueryTreeReply::try_parse(blob).ok()?;
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            h = mix(h, r.root as u64);
            h = mix(h, r.parent as u64);
            for &c in &r.children {
                h = mix(h, c as u64);
            }
            Some(mix(h, r.children.len() as u64))
        }
        4 => {
            let (r, _) = xproto::GetPropertyReply::try_parse(blob).ok()?;
            h = mix(h, r.format as u64);
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            h = mix(h, r.type_ as u64);
            h = mix(h, r.bytes_after as u64);
            h = mix(h, r.value_len as u64);
            h = mix(h, r.value.len() as u64);
            Some(fold_bytes(h, &r.value))
        }
        5 => {
            let (r, _) = xproto::ListExtensionsReply::try_parse(blob).ok()?;
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            for s in &r.names {
                h = mix(h, s.name.len() as u64);
                h = fold_bytes(h, &s.name);
            }
            Some(mix(h, r.names.len() as u64))
        }
        6 => {
            let (r, _) = xproto::QueryPointerReply::try_parse(blob).ok()?;
            h = mix(h, b2u(r.same_screen));
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            h = mix(h, r.root as u64);
            h = mix(h, r.child as u64);
            h = mix(h, (r.root_x as u16) as u64);
            h = mix(h, (r.root_y as u16) as u64);
            h = mix(h, (r.win_x as u16) as u64);
            h = mix(h, (r.win_y as u16) as u64);
            Some(mix(h, u32::from(r.mask) as u64))
        }
        7 => {
            let (r, _) = xproto::InternAtomReply::try_parse(blob).ok()?;
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            Some(mix(h, r.atom as u64))
        }
        8 => {
            let (r, _) = xproto::GetAtomNameReply::try_parse(blob).ok()?;
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            h = mix(h, r.name.len() as u64);
            Some(fold_bytes(h, &r.name))
        }
        9 => {
            let (r, _) = xproto::QueryExtensionReply::try_parse(blob).ok()?;
            h = mix(h, r.sequence as u64);
            h = mix(h, r.length as u64);
            h = mix(h, b2u(r.present));
            h = mix(h, r.major_opcode as u64);
            h = mix(h, r.first_event as u64);
            Some(mix(h, r.first_error as u64))
        }
        10 => {
            let (r, _) = xproto::GetKeyboardMappingReply::try_parse(blob).ok()?;
            h = mix(h, r.keysyms_per_keycode as u64);
            h = mix(h, r.sequence as u64);
            for &ks in &r.keysyms {
                h = mix(h, ks as u64);
            }
            Some(mix(h, r.keysyms.len() as u64))
        }
        _ => None,
    }
}

fn fold_cw_aux(mut h: u64, a: &xproto::CreateWindowAux) -> u64 {
    let mut mask: u32 = 0;
    let mut vals = [0u32; 15];
    let mut n: usize = 0;
    if let Some(v) = a.background_pixmap { mask |= 1 << 0; vals[n] = v; n += 1; }
    if let Some(v) = a.background_pixel { mask |= 1 << 1; vals[n] = v; n += 1; }
    if let Some(v) = a.border_pixmap { mask |= 1 << 2; vals[n] = v; n += 1; }
    if let Some(v) = a.border_pixel { mask |= 1 << 3; vals[n] = v; n += 1; }
    if let Some(v) = a.bit_gravity { mask |= 1 << 4; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.win_gravity { mask |= 1 << 5; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.backing_store { mask |= 1 << 6; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.backing_planes { mask |= 1 << 7; vals[n] = v; n += 1; }
    if let Some(v) = a.backing_pixel { mask |= 1 << 8; vals[n] = v; n += 1; }
    if let Some(v) = a.override_redirect { mask |= 1 << 9; vals[n] = v; n += 1; }
    if let Some(v) = a.save_under { mask |= 1 << 10; vals[n] = v; n += 1; }
    if let Some(v) = a.event_mask { mask |= 1 << 11; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.do_not_propogate_mask { mask |= 1 << 12; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.colormap { mask |= 1 << 13; vals[n] = v; n += 1; }
    if let Some(v) = a.cursor { mask |= 1 << 14; vals[n] = v; n += 1; }
    h = mix(h, mask as u64);
    for &v in &vals[..n] {
        h = mix(h, v as u64);
    }
    mix(h, n as u64)
}

fn fold_cwa_aux(mut h: u64, a: &xproto::ChangeWindowAttributesAux) -> u64 {
    let mut mask: u32 = 0;
    let mut vals = [0u32; 15];
    let mut n: usize = 0;
    if let Some(v) = a.background_pixmap { mask |= 1 << 0; vals[n] = v; n += 1; }
    if let Some(v) = a.background_pixel { mask |= 1 << 1; vals[n] = v; n += 1; }
    if let Some(v) = a.border_pixmap { mask |= 1 << 2; vals[n] = v; n += 1; }
    if let Some(v) = a.border_pixel { mask |= 1 << 3; vals[n] = v; n += 1; }
    if let Some(v) = a.bit_gravity { mask |= 1 << 4; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.win_gravity { mask |= 1 << 5; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.backing_store { mask |= 1 << 6; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.backing_planes { mask |= 1 << 7; vals[n] = v; n += 1; }
    if let Some(v) = a.backing_pixel { mask |= 1 << 8; vals[n] = v; n += 1; }
    if let Some(v) = a.override_redirect { mask |= 1 << 9; vals[n] = v; n += 1; }
    if let Some(v) = a.save_under { mask |= 1 << 10; vals[n] = v; n += 1; }
    if let Some(v) = a.event_mask { mask |= 1 << 11; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.do_not_propogate_mask { mask |= 1 << 12; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.colormap { mask |= 1 << 13; vals[n] = v; n += 1; }
    if let Some(v) = a.cursor { mask |= 1 << 14; vals[n] = v; n += 1; }
    h = mix(h, mask as u64);
    for &v in &vals[..n] {
        h = mix(h, v as u64);
    }
    mix(h, n as u64)
}

fn fold_config_aux(mut h: u64, a: &xproto::ConfigureWindowAux) -> u64 {
    let mut mask: u16 = 0;
    let mut vals = [0u32; 7];
    let mut n: usize = 0;
    if let Some(v) = a.x { mask |= 1 << 0; vals[n] = v as u32; n += 1; }
    if let Some(v) = a.y { mask |= 1 << 1; vals[n] = v as u32; n += 1; }
    if let Some(v) = a.width { mask |= 1 << 2; vals[n] = v; n += 1; }
    if let Some(v) = a.height { mask |= 1 << 3; vals[n] = v; n += 1; }
    if let Some(v) = a.border_width { mask |= 1 << 4; vals[n] = v; n += 1; }
    if let Some(v) = a.sibling { mask |= 1 << 5; vals[n] = v; n += 1; }
    if let Some(v) = a.stack_mode { mask |= 1 << 6; vals[n] = u32::from(v); n += 1; }
    h = mix(h, mask as u64);
    for &v in &vals[..n] {
        h = mix(h, v as u64);
    }
    mix(h, n as u64)
}

fn fold_gc_aux(mut h: u64, a: &xproto::CreateGCAux) -> u64 {
    let mut mask: u32 = 0;
    let mut vals = [0u32; 23];
    let mut n: usize = 0;
    if let Some(v) = a.function { mask |= 1 << 0; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.plane_mask { mask |= 1 << 1; vals[n] = v; n += 1; }
    if let Some(v) = a.foreground { mask |= 1 << 2; vals[n] = v; n += 1; }
    if let Some(v) = a.background { mask |= 1 << 3; vals[n] = v; n += 1; }
    if let Some(v) = a.line_width { mask |= 1 << 4; vals[n] = v; n += 1; }
    if let Some(v) = a.line_style { mask |= 1 << 5; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.cap_style { mask |= 1 << 6; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.join_style { mask |= 1 << 7; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.fill_style { mask |= 1 << 8; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.fill_rule { mask |= 1 << 9; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.tile { mask |= 1 << 10; vals[n] = v; n += 1; }
    if let Some(v) = a.stipple { mask |= 1 << 11; vals[n] = v; n += 1; }
    if let Some(v) = a.tile_stipple_x_origin { mask |= 1 << 12; vals[n] = v as u32; n += 1; }
    if let Some(v) = a.tile_stipple_y_origin { mask |= 1 << 13; vals[n] = v as u32; n += 1; }
    if let Some(v) = a.font { mask |= 1 << 14; vals[n] = v; n += 1; }
    if let Some(v) = a.subwindow_mode { mask |= 1 << 15; vals[n] = u32::from(v); n += 1; }
    if let Some(v) = a.graphics_exposures { mask |= 1 << 16; vals[n] = v; n += 1; }
    if let Some(v) = a.clip_x_origin { mask |= 1 << 17; vals[n] = v as u32; n += 1; }
    if let Some(v) = a.clip_y_origin { mask |= 1 << 18; vals[n] = v as u32; n += 1; }
    if let Some(v) = a.clip_mask { mask |= 1 << 19; vals[n] = v; n += 1; }
    if let Some(v) = a.dash_offset { mask |= 1 << 20; vals[n] = v; n += 1; }
    if let Some(v) = a.dashes { mask |= 1 << 21; vals[n] = v; n += 1; }
    if let Some(v) = a.arc_mode { mask |= 1 << 22; vals[n] = u32::from(v); n += 1; }
    h = mix(h, mask as u64);
    for &v in &vals[..n] {
        h = mix(h, v as u64);
    }
    mix(h, n as u64)
}

fn fold_request(mut h: u64, blob: &[u8]) -> Option<u64> {
    let (hdr, body) = parse_request_header(blob, BigRequests::NotEnabled).ok()?;
    let expected = (hdr.remaining_length as usize + 1) * 4;
    if blob.len() != expected {
        return None;
    }
    let mut fds = Vec::new();
    let req = Request::parse(hdr, body, &mut fds, &EmptyExtProvider).ok()?;
    match req {
        Request::CreateWindow(r) => {
            h = mix(h, xproto::CREATE_WINDOW_REQUEST as u64);
            h = mix(h, r.depth as u64);
            h = mix(h, r.wid as u64);
            h = mix(h, r.parent as u64);
            h = mix(h, (r.x as u16) as u64);
            h = mix(h, (r.y as u16) as u64);
            h = mix(h, r.width as u64);
            h = mix(h, r.height as u64);
            h = mix(h, r.border_width as u64);
            h = mix(h, u32::from(r.class) as u64);
            h = mix(h, r.visual as u64);
            Some(fold_cw_aux(h, &r.value_list))
        }
        Request::ChangeWindowAttributes(r) => {
            h = mix(h, xproto::CHANGE_WINDOW_ATTRIBUTES_REQUEST as u64);
            h = mix(h, r.window as u64);
            Some(fold_cwa_aux(h, &r.value_list))
        }
        Request::MapWindow(r) => {
            h = mix(h, xproto::MAP_WINDOW_REQUEST as u64);
            Some(mix(h, r.window as u64))
        }
        Request::UnmapWindow(r) => {
            h = mix(h, xproto::UNMAP_WINDOW_REQUEST as u64);
            Some(mix(h, r.window as u64))
        }
        Request::ConfigureWindow(r) => {
            h = mix(h, xproto::CONFIGURE_WINDOW_REQUEST as u64);
            h = mix(h, r.window as u64);
            Some(fold_config_aux(h, &r.value_list))
        }
        Request::GetGeometry(r) => {
            h = mix(h, xproto::GET_GEOMETRY_REQUEST as u64);
            Some(mix(h, r.drawable as u64))
        }
        Request::QueryTree(r) => {
            h = mix(h, xproto::QUERY_TREE_REQUEST as u64);
            Some(mix(h, r.window as u64))
        }
        Request::InternAtom(r) => {
            h = mix(h, xproto::INTERN_ATOM_REQUEST as u64);
            h = mix(h, b2u(r.only_if_exists));
            h = mix(h, r.name.len() as u64);
            Some(fold_bytes(h, &r.name))
        }
        Request::ChangeProperty(r) => {
            h = mix(h, xproto::CHANGE_PROPERTY_REQUEST as u64);
            h = mix(h, u32::from(r.mode) as u64);
            h = mix(h, r.window as u64);
            h = mix(h, r.property as u64);
            h = mix(h, r.type_ as u64);
            h = mix(h, r.format as u64);
            h = mix(h, r.data_len as u64);
            h = mix(h, r.data.len() as u64);
            Some(fold_bytes(h, &r.data))
        }
        Request::GetProperty(r) => {
            h = mix(h, xproto::GET_PROPERTY_REQUEST as u64);
            h = mix(h, b2u(r.delete));
            h = mix(h, r.window as u64);
            h = mix(h, r.property as u64);
            h = mix(h, r.type_ as u64);
            h = mix(h, r.long_offset as u64);
            Some(mix(h, r.long_length as u64))
        }
        Request::SendEvent(r) => {
            h = mix(h, xproto::SEND_EVENT_REQUEST as u64);
            h = mix(h, b2u(r.propagate));
            h = mix(h, r.destination as u64);
            h = mix(h, u32::from(r.event_mask) as u64);
            Some(fold_bytes(h, &r.event[..]))
        }
        Request::CreateGC(r) => {
            h = mix(h, xproto::CREATE_GC_REQUEST as u64);
            h = mix(h, r.cid as u64);
            h = mix(h, r.drawable as u64);
            Some(fold_gc_aux(h, &r.value_list))
        }
        Request::FreeGC(r) => {
            h = mix(h, xproto::FREE_GC_REQUEST as u64);
            Some(mix(h, r.gc as u64))
        }
        Request::PolyFillRectangle(r) => {
            h = mix(h, xproto::POLY_FILL_RECTANGLE_REQUEST as u64);
            h = mix(h, r.drawable as u64);
            h = mix(h, r.gc as u64);
            for rc in r.rectangles.iter() {
                h = mix(h, (rc.x as u16) as u64);
                h = mix(h, (rc.y as u16) as u64);
                h = mix(h, rc.width as u64);
                h = mix(h, rc.height as u64);
            }
            Some(mix(h, r.rectangles.len() as u64))
        }
        Request::PutImage(r) => {
            h = mix(h, xproto::PUT_IMAGE_REQUEST as u64);
            h = mix(h, u32::from(r.format) as u64);
            h = mix(h, r.drawable as u64);
            h = mix(h, r.gc as u64);
            h = mix(h, r.width as u64);
            h = mix(h, r.height as u64);
            h = mix(h, (r.dst_x as u16) as u64);
            h = mix(h, (r.dst_y as u16) as u64);
            h = mix(h, r.left_pad as u64);
            h = mix(h, r.depth as u64);
            h = mix(h, r.data.len() as u64);
            Some(fold_bytes(h, &r.data))
        }
        Request::QueryExtension(r) => {
            h = mix(h, xproto::QUERY_EXTENSION_REQUEST as u64);
            h = mix(h, r.name.len() as u64);
            Some(fold_bytes(h, &r.name))
        }
        _ => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut setup_cnt: u64 = 0;
    let mut event_cnt: u64 = 0;
    let mut error_cnt: u64 = 0;
    let mut reply_cnt: u64 = 0;
    let mut req_cnt: u64 = 0;

    while pos < n {
        if n - pos < 6 {
            return REJECTED;
        }
        let kind = data[pos];
        let sub = data[pos + 1];
        let blen = u32::from_be_bytes([
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
            data[pos + 5],
        ]) as usize;
        pos += 6;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, kind as u64);
        h = mix(h, sub as u64);
        h = mix(h, blen as u64);
        h = match kind {
            0 => {
                setup_cnt += 1;
                match fold_setup(h, blob) {
                    Some(v) => v,
                    None => return REJECTED,
                }
            }
            1 => {
                event_cnt += 1;
                match fold_event(h, blob) {
                    Some(v) => v,
                    None => return REJECTED,
                }
            }
            2 => {
                error_cnt += 1;
                match fold_error(h, blob) {
                    Some(v) => v,
                    None => return REJECTED,
                }
            }
            3 => {
                reply_cnt += 1;
                match fold_reply(h, sub, blob) {
                    Some(v) => v,
                    None => return REJECTED,
                }
            }
            4 => {
                req_cnt += 1;
                match fold_request(h, blob) {
                    Some(v) => v,
                    None => return REJECTED,
                }
            }
            _ => return REJECTED,
        };
    }

    let total = setup_cnt + event_cnt + error_cnt + reply_cnt + req_cnt;
    if setup_cnt == 0 || total == 0 {
        return REJECTED;
    }
    h = mix(h, setup_cnt);
    h = mix(h, event_cnt);
    h = mix(h, error_cnt);
    h = mix(h, reply_cnt);
    h = mix(h, req_cnt);
    h = mix(h, total);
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
