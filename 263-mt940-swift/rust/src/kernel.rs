use chrono::Datelike;
use mt940::{
    AvailableBalance, Balance, DebitOrCredit, ExtDebitOrCredit, InformationToAccountOwner,
    TransactionTypeIdentificationCode, parse_mt940,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_len_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: &Option<String>) -> u64 {
    match opt {
        Some(s) => fold_len_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn dc_id(dc: &DebitOrCredit) -> u64 {
    match dc {
        DebitOrCredit::Credit => 1,
        DebitOrCredit::Debit => 2,
    }
}

#[inline(always)]
fn ext_dc_wire_id(dc: &ExtDebitOrCredit) -> u64 {
    // Note: `mt940 1.1.1` maps wire `"RC"` -> `ReverseDebit` and wire `"RD"` -> `ReverseCredit`
    // (see `mt940 1.1.1` `src/lib.rs` lines 245-248). Map back to canonical wire IDs:
    // `"C" => 1`, `"D" => 2`, `"RC" => 3`, `"RD" => 4`.
    match dc {
        ExtDebitOrCredit::Credit => 1,
        ExtDebitOrCredit::Debit => 2,
        ExtDebitOrCredit::ReverseDebit => 3,
        ExtDebitOrCredit::ReverseCredit => 4,
    }
}

fn tx_type_code_bytes(code: &TransactionTypeIdentificationCode) -> &[u8] {
    match code {
        TransactionTypeIdentificationCode::BNK => b"BNK",
        TransactionTypeIdentificationCode::BOE => b"BOE",
        TransactionTypeIdentificationCode::BRF => b"BRF",
        TransactionTypeIdentificationCode::CAR => b"CAR",
        TransactionTypeIdentificationCode::CAS => b"CAS",
        TransactionTypeIdentificationCode::CHG => b"CHG",
        TransactionTypeIdentificationCode::CHK => b"CHK",
        TransactionTypeIdentificationCode::CLR => b"CLR",
        TransactionTypeIdentificationCode::CMI => b"CMI",
        TransactionTypeIdentificationCode::CMN => b"CMN",
        TransactionTypeIdentificationCode::CMP => b"CMP",
        TransactionTypeIdentificationCode::CMS => b"CMS",
        TransactionTypeIdentificationCode::CMT => b"CMT",
        TransactionTypeIdentificationCode::CMZ => b"CMZ",
        TransactionTypeIdentificationCode::COL => b"COL",
        TransactionTypeIdentificationCode::COM => b"COM",
        TransactionTypeIdentificationCode::CPN => b"CPN",
        TransactionTypeIdentificationCode::DCR => b"DCR",
        TransactionTypeIdentificationCode::DDT => b"DDT",
        TransactionTypeIdentificationCode::DIS => b"DIS",
        TransactionTypeIdentificationCode::DIV => b"DIV",
        TransactionTypeIdentificationCode::EQA => b"EQA",
        TransactionTypeIdentificationCode::EXT => b"EXT",
        TransactionTypeIdentificationCode::FEX => b"FEX",
        TransactionTypeIdentificationCode::INT => b"INT",
        TransactionTypeIdentificationCode::LBX => b"LBX",
        TransactionTypeIdentificationCode::LDP => b"LDP",
        TransactionTypeIdentificationCode::MAR => b"MAR",
        TransactionTypeIdentificationCode::MAT => b"MAT",
        TransactionTypeIdentificationCode::MGT => b"MGT",
        TransactionTypeIdentificationCode::MSC => b"MSC",
        TransactionTypeIdentificationCode::NWI => b"NWI",
        TransactionTypeIdentificationCode::ODC => b"ODC",
        TransactionTypeIdentificationCode::OPT => b"OPT",
        TransactionTypeIdentificationCode::PCH => b"PCH",
        TransactionTypeIdentificationCode::POP => b"POP",
        TransactionTypeIdentificationCode::PRN => b"PRN",
        TransactionTypeIdentificationCode::REC => b"REC",
        TransactionTypeIdentificationCode::RED => b"RED",
        TransactionTypeIdentificationCode::RIG => b"RIG",
        TransactionTypeIdentificationCode::RTI => b"RTI",
        TransactionTypeIdentificationCode::SAL => b"SAL",
        TransactionTypeIdentificationCode::SEC => b"SEC",
        TransactionTypeIdentificationCode::SLE => b"SLE",
        TransactionTypeIdentificationCode::STO => b"STO",
        TransactionTypeIdentificationCode::STP => b"STP",
        TransactionTypeIdentificationCode::SUB => b"SUB",
        TransactionTypeIdentificationCode::SWP => b"SWP",
        TransactionTypeIdentificationCode::TAX => b"TAX",
        TransactionTypeIdentificationCode::TCK => b"TCK",
        TransactionTypeIdentificationCode::TCM => b"TCM",
        TransactionTypeIdentificationCode::TRA => b"TRA",
        TransactionTypeIdentificationCode::TRF => b"TRF",
        TransactionTypeIdentificationCode::TRN => b"TRN",
        TransactionTypeIdentificationCode::UWC => b"UWC",
        TransactionTypeIdentificationCode::VDA => b"VDA",
        TransactionTypeIdentificationCode::WAR => b"WAR",
        TransactionTypeIdentificationCode::NonStandard(s) => s.as_bytes(),
    }
}

#[inline]
fn fold_balance(mut h: u64, bal: &Balance) -> u64 {
    h = mix(h, if bal.is_intermediate { 1 } else { 0 });
    h = mix(h, dc_id(&bal.debit_credit_indicator));
    h = mix(h, bal.date.year() as u64);
    h = mix(h, bal.date.month() as u64);
    h = mix(h, bal.date.day() as u64);
    h = fold_bytes(h, bal.iso_currency_code.as_bytes());
    h = mix(h, bal.amount.mantissa() as u64);
    mix(h, bal.amount.scale() as u64)
}

#[inline]
fn fold_avail_balance(mut h: u64, bal: &AvailableBalance) -> u64 {
    h = mix(h, dc_id(&bal.debit_credit_indicator));
    h = mix(h, bal.date.year() as u64);
    h = mix(h, bal.date.month() as u64);
    h = mix(h, bal.date.day() as u64);
    h = fold_bytes(h, bal.iso_currency_code.as_bytes());
    h = mix(h, bal.amount.mantissa() as u64);
    mix(h, bal.amount.scale() as u64)
}

#[inline]
fn fold_info86(mut h: u64, info: &Option<InformationToAccountOwner>) -> u64 {
    let Some(v) = info else {
        return mix(h, 0);
    };
    match v {
        InformationToAccountOwner::Plain(text) => fold_len_str(mix(h, 1), text),
        InformationToAccountOwner::Structured {
            transaction_code,
            posting_text,
            prima_nota,
            unknown11,
            purpose,
            applicant_bin,
            applicant_iban,
            applicant_name,
            return_debit_notes,
            recipient_name,
            unknown38,
            additional_purpose,
            unknown70,
        } => {
            h = mix(h, 2);
            h = fold_len_str(h, transaction_code);
            h = fold_opt_str(h, posting_text);
            h = fold_opt_str(h, prima_nota);
            h = fold_opt_str(h, unknown11);
            h = fold_opt_str(h, purpose);
            h = fold_opt_str(h, applicant_bin);
            h = fold_opt_str(h, applicant_iban);
            h = fold_opt_str(h, applicant_name);
            h = fold_opt_str(h, return_debit_notes);
            h = fold_opt_str(h, recipient_name);
            h = fold_opt_str(h, unknown38);
            h = fold_opt_str(h, additional_purpose);
            fold_opt_str(h, unknown70)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let text = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let messages = match parse_mt940(text) {
        Ok(ms) => ms,
        Err(_) => return REJECTED,
    };
    if messages.is_empty() {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut total_txs: u64 = 0;

    for msg in &messages {
        h = fold_len_str(h, &msg.transaction_ref_no);
        h = fold_opt_str(h, &msg.ref_to_related_msg);
        h = fold_len_str(h, &msg.account_id);
        h = fold_len_str(h, &msg.statement_no);
        h = fold_opt_str(h, &msg.sequence_no);
        h = fold_balance(h, &msg.opening_balance);

        let tx_count = msg.statement_lines.len() as u64;
        total_txs += tx_count;
        for sl in &msg.statement_lines {
            h = mix(h, sl.value_date.year() as u64);
            h = mix(h, sl.value_date.month() as u64);
            h = mix(h, sl.value_date.day() as u64);
            match sl.entry_date {
                Some(ed) => {
                    h = mix(h, 1);
                    h = mix(h, ed.month() as u64);
                    h = mix(h, ed.day() as u64);
                }
                None => {
                    h = mix(h, 0);
                }
            }
            h = mix(h, ext_dc_wire_id(&sl.ext_debit_credit_indicator));
            match &sl.funds_code {
                Some(fc) => {
                    let b = fc.as_bytes();
                    if b.is_empty() {
                        return REJECTED;
                    }
                    h = mix(h, 1);
                    h = mix(h, b[0] as u64);
                }
                None => {
                    h = mix(h, 0);
                }
            }
            h = mix(h, sl.amount.mantissa() as u64);
            h = mix(h, sl.amount.scale() as u64);
            h = fold_bytes(h, tx_type_code_bytes(&sl.transaction_type_ident_code));
            h = fold_len_str(h, &sl.customer_ref);
            h = fold_opt_str(h, &sl.bank_ref);
            h = fold_opt_str(h, &sl.supplementary_details);
            h = fold_info86(h, &sl.information_to_account_owner);
        }

        h = mix(h, tx_count);
        h = fold_balance(h, &msg.closing_balance);
        match &msg.closing_available_balance {
            Some(ab) => {
                h = mix(h, 1);
                h = fold_avail_balance(h, ab);
            }
            None => {
                h = mix(h, 0);
            }
        }
        match &msg.forward_available_balance {
            Some(ab) => {
                h = mix(h, 1);
                h = fold_avail_balance(h, ab);
            }
            None => {
                h = mix(h, 0);
            }
        }
        h = fold_info86(h, &msg.information_to_account_owner);
    }

    h = mix(h, messages.len() as u64);
    h = mix(h, total_txs);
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
