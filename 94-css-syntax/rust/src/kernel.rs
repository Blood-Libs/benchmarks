use cssparser::{
    AtRuleParser, CowRcStr, DeclarationParser, ParseError, Parser, ParserState,
    QualifiedRuleParser, RuleBodyItemParser, RuleBodyParser, StyleSheetParser, Token,
    parse_important,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn fold_signed_i64(h: u64, v: i64) -> u64 {
    if v < 0 {
        mix(mix(h, 1), (-v) as u64)
    } else {
        mix(mix(h, 0), v as u64)
    }
}

#[inline]
fn round_f64_scaled(val: f64, scale: f64) -> i64 {
    let s = val * scale;
    if s >= 0.0 {
        (s + 0.5) as i64
    } else {
        (s - 0.5) as i64
    }
}

#[inline]
fn fold_delim(h: u64, ch: char) -> u64 {
    mix(mix(h, 6), ch as u32 as u64)
}

fn fold_one_token<'i>(h: u64, tok: Token<'i>, input: &mut Parser<'i>) -> Result<u64, ParseError<()>> {
    match tok {
        Token::WhiteSpace(_) | Token::Comment(_) => Ok(h),
        Token::Ident(s) => Ok(fold_str(mix(h, 1), &s)),
        Token::AtKeyword(s) => Ok(fold_str(mix(h, 2), &s)),
        Token::Hash(s) => Ok(fold_str(mix(mix(h, 3), 0), &s)),
        Token::IDHash(s) => Ok(fold_str(mix(mix(h, 3), 1), &s)),
        Token::QuotedString(s) => Ok(fold_str(mix(h, 4), &s)),
        Token::UnquotedUrl(s) => Ok(fold_str(mix(h, 5), &s)),
        Token::Delim(c) => Ok(fold_delim(h, c)),
        // cssparser emits compound attribute match tokens whereas W3C CSS Syntax L3 splits into two Delims
        Token::IncludeMatch => Ok(fold_delim(fold_delim(h, '~'), '=')),
        Token::DashMatch => Ok(fold_delim(fold_delim(h, '|'), '=')),
        Token::PrefixMatch => Ok(fold_delim(fold_delim(h, '^'), '=')),
        Token::SuffixMatch => Ok(fold_delim(fold_delim(h, '$'), '=')),
        Token::SubstringMatch => Ok(fold_delim(fold_delim(h, '*'), '=')),
        Token::Number { value, .. } => {
            let q = round_f64_scaled(value as f64, 1000.0);
            Ok(fold_signed_i64(mix(h, 7), q))
        }
        Token::Percentage { unit_value, .. } => {
            let q = round_f64_scaled((unit_value as f64) * 100.0, 100.0);
            Ok(fold_signed_i64(mix(h, 8), q))
        }
        Token::Dimension { value, unit, .. } => {
            let q = round_f64_scaled(value as f64, 1000.0);
            Ok(fold_str(fold_signed_i64(mix(h, 9), q), &unit))
        }
        Token::Colon => Ok(mix(h, 10)),
        Token::Semicolon => Ok(mix(h, 11)),
        Token::Comma => Ok(mix(h, 12)),
        Token::Function(name) => {
            let h1 = fold_str(mix(h, 20), &name);
            let h2 = input.parse_nested_block(|nested| fold_token_stream(nested, h1))?;
            Ok(mix(h2, 21))
        }
        Token::ParenthesisBlock => {
            let h1 = mix(h, 22);
            let h2 = input.parse_nested_block(|nested| fold_token_stream(nested, h1))?;
            Ok(mix(h2, 23))
        }
        Token::SquareBracketBlock => {
            let h1 = mix(h, 24);
            let h2 = input.parse_nested_block(|nested| fold_token_stream(nested, h1))?;
            Ok(mix(h2, 25))
        }
        Token::CurlyBracketBlock => {
            let h1 = mix(h, 26);
            let h2 = input.parse_nested_block(|nested| fold_token_stream(nested, h1))?;
            Ok(mix(h2, 27))
        }
        _ => Err(ParseError::unexpected_token()),
    }
}

fn fold_token_stream<'i>(input: &mut Parser<'i>, mut h: u64) -> Result<u64, ParseError<()>> {
    while let Ok(tok) = input.next() {
        let tok = tok.clone();
        h = fold_one_token(h, tok, input)?;
    }
    Ok(h)
}

#[derive(Clone, Copy)]
struct DeclFold {
    hash: u64,
    important: bool,
}

struct DeclOnlyParser;

impl<'i> DeclarationParser<'i> for DeclOnlyParser {
    type Declaration = DeclFold;
    type Error = ();

    fn parse_value(
        &mut self,
        name: CowRcStr<'i>,
        input: &mut Parser<'i>,
        _declaration_start: &ParserState,
    ) -> Result<DeclFold, ParseError<()>> {
        let mut dh = fold_str(FNV_OFFSET, &name);
        let mut important = false;
        loop {
            input.skip_whitespace();
            let start = input.state();
            let Ok(tok) = input.next() else {
                break;
            };
            let tok = tok.clone();
            if tok == Token::Delim('!') {
                input.reset(&start);
                if parse_important(input).is_ok() && input.is_exhausted() {
                    important = true;
                    break;
                }
                input.reset(&start);
                let tok2 = input.next().unwrap().clone();
                dh = fold_one_token(dh, tok2, input)?;
            } else {
                dh = fold_one_token(dh, tok, input)?;
            }
        }
        dh = mix(dh, if important { 1 } else { 0 });
        Ok(DeclFold {
            hash: dh,
            important,
        })
    }
}

impl<'i> QualifiedRuleParser<'i> for DeclOnlyParser {
    type Prelude = ();
    type QualifiedRule = DeclFold;
    type Error = ();
}

impl<'i> AtRuleParser<'i> for DeclOnlyParser {
    type Prelude = ();
    type AtRule = DeclFold;
    type Error = ();
}

impl<'i> RuleBodyItemParser<'i, DeclFold, ()> for DeclOnlyParser {
    fn parse_declarations(&self) -> bool {
        true
    }
    fn parse_qualified(&self) -> bool {
        false
    }
}

fn parse_decl_block<'i>(input: &mut Parser<'i>) -> Result<(u64, u64, u64), ParseError<()>> {
    let mut decl_parser = DeclOnlyParser;
    let mut list_h = FNV_OFFSET;
    let mut n_decls: u64 = 0;
    let mut n_imp: u64 = 0;
    for item in RuleBodyParser::new(input, &mut decl_parser) {
        let d = item.map_err(|(e, _, _)| e)?;
        list_h = mix(list_h, d.hash);
        n_decls += 1;
        if d.important {
            n_imp += 1;
        }
    }
    Ok((list_h, n_decls, n_imp))
}

#[derive(Clone, Copy)]
struct RuleFold {
    hash: u64,
    decls: u64,
    importants: u64,
    nested_rules: u64,
}

struct AtPrelude<'i> {
    name: CowRcStr<'i>,
    hash: u64,
}

struct SheetParser;

impl<'i> QualifiedRuleParser<'i> for SheetParser {
    type Prelude = u64;
    type QualifiedRule = RuleFold;
    type Error = ();

    fn parse_prelude(&mut self, input: &mut Parser<'i>) -> Result<u64, ParseError<()>> {
        fold_token_stream(input, mix(FNV_OFFSET, 1))
    }

    fn parse_block(
        &mut self,
        prelude: u64,
        _start: &ParserState,
        input: &mut Parser<'i>,
    ) -> Result<RuleFold, ParseError<()>> {
        let (dh, n_decls, n_imp) = parse_decl_block(input)?;
        let rh = mix(mix(mix(prelude, dh), n_decls), n_imp);
        Ok(RuleFold {
            hash: rh,
            decls: n_decls,
            importants: n_imp,
            nested_rules: 0,
        })
    }
}

impl<'i> AtRuleParser<'i> for SheetParser {
    type Prelude = AtPrelude<'i>;
    type AtRule = RuleFold;
    type Error = ();

    fn parse_prelude(
        &mut self,
        name: CowRcStr<'i>,
        input: &mut Parser<'i>,
    ) -> Result<AtPrelude<'i>, ParseError<()>> {
        let rh0 = fold_token_stream(input, fold_str(mix(FNV_OFFSET, 2), &name))?;
        Ok(AtPrelude { name, hash: rh0 })
    }

    fn rule_without_block(
        &mut self,
        prelude: AtPrelude<'i>,
        _start: &ParserState,
    ) -> Result<RuleFold, ()> {
        Ok(RuleFold {
            hash: mix(prelude.hash, 0),
            decls: 0,
            importants: 0,
            nested_rules: 0,
        })
    }

    fn parse_block(
        &mut self,
        prelude: AtPrelude<'i>,
        _start: &ParserState,
        input: &mut Parser<'i>,
    ) -> Result<RuleFold, ParseError<()>> {
        let rh1 = mix(prelude.hash, 1);
        if prelude.name.eq_ignore_ascii_case("font-face") {
            let (dh, n_decls, n_imp) = parse_decl_block(input)?;
            let final_rh = mix(mix(mix(rh1, dh), n_decls), n_imp);
            return Ok(RuleFold {
                hash: final_rh,
                decls: n_decls,
                importants: n_imp,
                nested_rules: 0,
            });
        }
        let mut ch = FNV_OFFSET;
        let mut n_child: u64 = 0;
        let mut sum_decls: u64 = 0;
        let mut sum_imp: u64 = 0;
        let mut sum_nested: u64 = 0;
        for item in StyleSheetParser::new(input, self) {
            let cf = item.map_err(|(e, _, _)| e)?;
            ch = mix(ch, cf.hash);
            n_child += 1;
            sum_decls += cf.decls;
            sum_imp += cf.importants;
            sum_nested += 1 + cf.nested_rules;
        }
        let final_rh = mix(mix(rh1, ch), n_child);
        Ok(RuleFold {
            hash: final_rh,
            decls: sum_decls,
            importants: sum_imp,
            nested_rules: sum_nested,
        })
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut sheet_count: u64 = 0;
    let mut total_rules: u64 = 0;
    let mut total_decls: u64 = 0;
    let mut total_importants: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let mut parser = Parser::new(src);
        let mut sheet_parser = SheetParser;
        let mut n_top: u64 = 0;
        for item in StyleSheetParser::new(&mut parser, &mut sheet_parser) {
            let Ok(rf) = item else {
                return REJECTED;
            };
            h = mix(h, rf.hash);
            n_top += 1;
            total_rules += 1 + rf.nested_rules;
            total_decls += rf.decls;
            total_importants += rf.importants;
        }
        h = mix(h, n_top);
        sheet_count += 1;
    }

    mix(
        mix(mix(mix(h, sheet_count), total_rules), total_decls),
        total_importants,
    )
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
