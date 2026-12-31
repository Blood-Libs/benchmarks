use orgize::ast::{Headline, Link, SourceBlock, TodoType};
use orgize::export::{Container, Event, TraversalContext, Traverser};
use orgize::Org;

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
fn fold_str_trim_nl(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    let mut hi = b.len();
    while hi > 0 && (b[hi - 1] == b'\n' || b[hi - 1] == b'\r') {
        hi -= 1;
    }
    let slice = &b[..hi];
    fold_bytes(mix(h, slice.len() as u64), slice)
}

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[derive(Default)]
struct DocMetrics {
    headlines: Vec<Headline>,
    code_blocks: Vec<SourceBlock>,
    links: Vec<Link>,
    n_tables: u64,
    n_tables_hdr: u64,
    n_std_rows: u64,
    n_rule_rows: u64,
    n_lists: u64,
    n_ordered_lists: u64,
    n_desc_lists: u64,
    n_list_items: u64,
    n_cb_un: u64,
    n_cb_ch: u64,
    n_cb_pa: u64,
    n_drawers: u64,
    n_quotes: u64,
    n_examples: u64,
    n_bold: u64,
    n_italic: u64,
    n_code: u64,
    n_verbatim: u64,
    n_ts: u64,
}

impl Traverser for DocMetrics {
    fn event(&mut self, event: Event, _ctx: &mut TraversalContext) {
        match event {
            Event::Enter(Container::Headline(hdl)) => self.headlines.push(hdl),
            Event::Enter(Container::SourceBlock(sb)) => self.code_blocks.push(sb),
            Event::Enter(Container::Link(lk)) => self.links.push(lk),
            Event::Enter(Container::OrgTable(tbl)) => {
                self.n_tables += 1;
                if tbl.has_header() {
                    self.n_tables_hdr += 1;
                }
            }
            Event::Enter(Container::OrgTableRow(row)) => {
                if row.is_standard() {
                    self.n_std_rows += 1;
                } else if row.is_rule() {
                    self.n_rule_rows += 1;
                }
            }
            Event::Enter(Container::List(list)) => {
                self.n_lists += 1;
                if list.is_ordered() {
                    self.n_ordered_lists += 1;
                } else if list.is_descriptive() {
                    self.n_desc_lists += 1;
                }
            }
            Event::Enter(Container::ListItem(item)) => {
                self.n_list_items += 1;
                if let Some(cb) = item.checkbox() {
                    match cb.as_ref() {
                        " " => self.n_cb_un += 1,
                        "X" | "x" => self.n_cb_ch += 1,
                        "-" => self.n_cb_pa += 1,
                        _ => {}
                    }
                }
            }
            Event::Enter(Container::Drawer(_)) => self.n_drawers += 1,
            Event::Enter(Container::QuoteBlock(_)) => self.n_quotes += 1,
            Event::Enter(Container::ExampleBlock(_)) => self.n_examples += 1,
            Event::Enter(Container::Bold(_)) => self.n_bold += 1,
            Event::Enter(Container::Italic(_)) => self.n_italic += 1,
            Event::Enter(Container::Code(_)) => self.n_code += 1,
            Event::Enter(Container::Verbatim(_)) => self.n_verbatim += 1,
            Event::Timestamp(_) => self.n_ts += 1,
            _ => {}
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut total_headlines: u64 = 0;
    let mut total_todos: u64 = 0;
    let mut total_dones: u64 = 0;
    let mut total_src: u64 = 0;
    let mut total_links: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let org = Org::parse(src);
        let mut m = DocMetrics::default();
        org.traverse(&mut m);

        doc_count += 1;
        let title = org.title();
        h = fold_opt_str(h, title.as_deref());

        // File-level :PROPERTIES: drawer
        if let Some(pd) = org.document().properties() {
            let props: Vec<_> = pd.iter().collect();
            h = mix(h, props.len() as u64);
            for (k, v) in props {
                h = fold_str(h, k.as_ref());
                h = fold_str(h, v.as_ref());
            }
        } else {
            h = mix(h, 0);
        }

        // Headlines in document pre-order
        let n_hdls = m.headlines.len() as u64;
        h = mix(h, n_hdls);
        total_headlines += n_hdls;
        for hd in &m.headlines {
            let todo_code: u64 = match hd.todo_type() {
                None => 0,
                Some(TodoType::Todo) => {
                    total_todos += 1;
                    1
                }
                Some(TodoType::Done) => {
                    total_dones += 1;
                    2
                }
            };
            h = mix(h, hd.level() as u64);
            h = mix(h, todo_code);
            let tk = hd.todo_keyword();
            h = fold_opt_str(h, tk.as_deref());
            let pr = hd.priority();
            h = fold_opt_str(h, pr.as_deref());
            let tr = hd.title_raw();
            h = fold_str(h, tr.trim());
            let tags: Vec<_> = hd.tags().collect();
            h = mix(h, tags.len() as u64);
            for t in tags {
                h = fold_str(h, t.as_ref());
            }
            let mut plan_mask: u64 = 0;
            if hd.scheduled().is_some() {
                plan_mask |= 1;
            }
            if hd.deadline().is_some() {
                plan_mask |= 2;
            }
            if hd.closed().is_some() {
                plan_mask |= 4;
            }
            h = mix(h, plan_mask);
            if let Some(pd) = hd.properties() {
                let props: Vec<_> = pd.iter().collect();
                h = mix(h, props.len() as u64);
                for (k, v) in props {
                    h = fold_str(h, k.as_ref());
                    h = fold_str(h, v.as_ref());
                }
            } else {
                h = mix(h, 0);
            }
        }

        // Babel source blocks in document order
        let n_src = m.code_blocks.len() as u64;
        h = mix(h, n_src);
        total_src += n_src;
        for sb in &m.code_blocks {
            let lang = sb.language();
            h = fold_opt_str(h, lang.as_deref());
            let params = sb.parameters();
            h = fold_opt_str(h, params.as_deref());
            let val = sb.value();
            h = fold_str_trim_nl(h, &val);
        }

        // Links in document order
        let n_links = m.links.len() as u64;
        h = mix(h, n_links);
        total_links += n_links;
        for lk in &m.links {
            let path = lk.path();
            h = fold_str(h, path.as_ref());
            h = mix(h, if lk.has_description() { 1 } else { 0 });
        }

        // Order-independent block, table, list, drawer, and inline metrics
        h = mix(h, m.n_tables);
        h = mix(h, m.n_tables_hdr);
        h = mix(h, m.n_std_rows);
        h = mix(h, m.n_rule_rows);
        h = mix(h, m.n_lists);
        h = mix(h, m.n_ordered_lists);
        h = mix(h, m.n_desc_lists);
        h = mix(h, m.n_list_items);
        h = mix(h, m.n_cb_un);
        h = mix(h, m.n_cb_ch);
        h = mix(h, m.n_cb_pa);
        h = mix(h, m.n_drawers);
        h = mix(h, m.n_quotes);
        h = mix(h, m.n_examples);
        h = mix(h, m.n_bold);
        h = mix(h, m.n_italic);
        h = mix(h, m.n_code);
        h = mix(h, m.n_verbatim);
        h = mix(h, m.n_ts);
    }

    h = mix(h, doc_count);
    h = mix(h, total_headlines);
    h = mix(h, total_todos);
    h = mix(h, total_dones);
    h = mix(h, total_src);
    h = mix(h, total_links);
    h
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
