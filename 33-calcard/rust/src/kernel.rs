use calcard::icalendar::{ICalendarComponent, ICalendarComponentType, ICalendarProperty};
use calcard::vcard::{VCardEntry, VCardProperty};
use calcard::{Entry, Parser};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_nonempty_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) if !s.is_empty() => fold_str(mix(h, 1), s),
        _ => mix(h, 0),
    }
}

fn ical_prop_text<'a>(comp: &'a ICalendarComponent, prop: &ICalendarProperty) -> Option<&'a str> {
    comp.property(prop)
        .and_then(|e| e.values.first())
        .and_then(|v| v.as_text())
}

fn vcard_entry_text(entry: &VCardEntry) -> &str {
    entry
        .values
        .first()
        .and_then(|v| v.as_text())
        .unwrap_or("")
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let src = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let mut parser = Parser::new(src);
    let mut h = FNV_OFFSET;
    let mut ical_count: u64 = 0;
    let mut vcard_count: u64 = 0;
    let mut event_count: u64 = 0;
    let mut alarm_count: u64 = 0;

    loop {
        match parser.entry() {
            Entry::ICalendar(cal) => {
                ical_count += 1;
                h = mix(h, 1);
                let mut cal_events: u64 = 0;
                for (comp_idx, comp) in cal.components.iter().enumerate() {
                    if comp.component_type == ICalendarComponentType::VEvent {
                        cal_events += 1;
                        event_count += 1;
                        h = mix(h, 11);
                        h = fold_opt_str(h, comp.uid());
                        h = fold_opt_str(h, ical_prop_text(comp, &ICalendarProperty::Summary));
                        h = fold_opt_str(h, ical_prop_text(comp, &ICalendarProperty::Location));
                        h = fold_opt_str(h, ical_prop_text(comp, &ICalendarProperty::Description));

                        let att_count = comp.properties(&ICalendarProperty::Attendee).count() as u64;
                        h = mix(h, att_count);
                        for att in comp.properties(&ICalendarProperty::Attendee) {
                            let uri = att
                                .values
                                .first()
                                .and_then(|v| v.as_text())
                                .unwrap_or("");
                            h = fold_str(h, uri);
                        }

                        let ev_alarm_count = cal.alarms_for_id(comp_idx as u32).count() as u64;
                        h = mix(h, ev_alarm_count);
                        for alarm in cal.alarms_for_id(comp_idx as u32) {
                            alarm_count += 1;
                            h = fold_opt_str(h, ical_prop_text(alarm, &ICalendarProperty::Description));
                        }
                    }
                }
                h = mix(h, cal_events);
            }
            Entry::VCard(card) => {
                vcard_count += 1;
                h = mix(h, 2);
                h = fold_opt_str(h, card.uid());

                let fn_count = card.properties(&VCardProperty::Fn).count() as u64;
                h = mix(h, fn_count);
                for entry in card.properties(&VCardProperty::Fn) {
                    h = fold_str(h, vcard_entry_text(entry));
                }

                if let Some(n_entry) = card.property(&VCardProperty::N) {
                    h = mix(h, 1);
                    h = fold_nonempty_opt_str(h, n_entry.values.first().and_then(|v| v.as_text()));
                    h = fold_nonempty_opt_str(h, n_entry.values.get(1).and_then(|v| v.as_text()));
                } else {
                    h = mix(h, 0);
                }

                let email_count = card.properties(&VCardProperty::Email).count() as u64;
                h = mix(h, email_count);
                for entry in card.properties(&VCardProperty::Email) {
                    h = fold_str(h, vcard_entry_text(entry));
                }

                let tel_count = card.properties(&VCardProperty::Tel).count() as u64;
                h = mix(h, tel_count);
                for entry in card.properties(&VCardProperty::Tel) {
                    h = fold_str(h, vcard_entry_text(entry));
                }

                let adr_count = card.properties(&VCardProperty::Adr).count() as u64;
                h = mix(h, adr_count);
                for entry in card.properties(&VCardProperty::Adr) {
                    h = fold_nonempty_opt_str(h, entry.values.get(2).and_then(|v| v.as_text()));
                    h = fold_nonempty_opt_str(h, entry.values.get(3).and_then(|v| v.as_text()));
                    h = fold_nonempty_opt_str(h, entry.values.get(6).and_then(|v| v.as_text()));
                }

                let org_count = card.properties(&VCardProperty::Org).count() as u64;
                h = mix(h, org_count);
                for entry in card.properties(&VCardProperty::Org) {
                    h = mix(h, entry.values.len() as u64);
                    for val in &entry.values {
                        h = fold_str(h, val.as_text().unwrap_or(""));
                    }
                }

                let note_count = card.properties(&VCardProperty::Note).count() as u64;
                h = mix(h, note_count);
                for entry in card.properties(&VCardProperty::Note) {
                    h = fold_str(h, vcard_entry_text(entry));
                }
            }
            Entry::Eof => break,
            _ => return REJECTED,
        }
    }

    if ical_count == 0 && vcard_count == 0 {
        return REJECTED;
    }

    h = mix(h, ical_count);
    h = mix(h, vcard_count);
    h = mix(h, event_count);
    mix(h, alarm_count)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
