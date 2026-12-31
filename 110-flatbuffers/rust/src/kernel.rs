use flatbuffers::{
    FlatBufferBuilder, Follow, ForwardsUOffset, InvalidFlatbuffer, Push, PushAlignment,
    SimpleToVerifyInSlice, Table, VOffsetT, Vector, Verifiable, Verifier, VerifierOptions,
    WIPOffset, buffer_has_identifier, follow_cast_ref, root_with_opts,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const VT_WEAPON_NAME: VOffsetT = 4;
const VT_WEAPON_DAMAGE: VOffsetT = 6;

const VT_MONSTER_ID: VOffsetT = 4;
const VT_MONSTER_POS: VOffsetT = 6;
const VT_MONSTER_HP: VOffsetT = 8;
const VT_MONSTER_MANA: VOffsetT = 10;
const VT_MONSTER_NAME: VOffsetT = 12;
const VT_MONSTER_INVENTORY: VOffsetT = 14;
const VT_MONSTER_WEAPONS: VOffsetT = 16;
const VT_MONSTER_TAGS: VOffsetT = 18;
const VT_MONSTER_EQUIPPED_TYPE: VOffsetT = 20;
const VT_MONSTER_EQUIPPED: VOffsetT = 22;

const VT_BATCH_ID: VOffsetT = 4;
const VT_BATCH_MONSTERS: VOffsetT = 6;

const EQUIP_WEAPON: u8 = 1;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn load_u16_le(data: &[u8], pos: usize) -> u16 {
    u16::from_le_bytes([data[pos], data[pos + 1]])
}

#[inline(always)]
fn load_i16_le(data: &[u8], pos: usize) -> i16 {
    i16::from_le_bytes([data[pos], data[pos + 1]])
}

#[inline(always)]
fn load_u32_le(data: &[u8], pos: usize) -> u32 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
}

// ---------------------------------------------------------------------------
// Idiomatic FlatBuffers Rust runtime bindings matching flatc-generated code
// ---------------------------------------------------------------------------

#[repr(transparent)]
#[derive(Clone, Copy, PartialEq)]
struct Vec3([u8; 12]);

impl Vec3 {
    #[inline(always)]
    fn from_raw_bits(xb: u32, yb: u32, zb: u32) -> Self {
        let mut raw = [0u8; 12];
        raw[0..4].copy_from_slice(&xb.to_le_bytes());
        raw[4..8].copy_from_slice(&yb.to_le_bytes());
        raw[8..12].copy_from_slice(&zb.to_le_bytes());
        Self(raw)
    }

    #[inline(always)]
    fn x_bits(&self) -> u32 {
        u32::from_le_bytes([self.0[0], self.0[1], self.0[2], self.0[3]])
    }

    #[inline(always)]
    fn y_bits(&self) -> u32 {
        u32::from_le_bytes([self.0[4], self.0[5], self.0[6], self.0[7]])
    }

    #[inline(always)]
    fn z_bits(&self) -> u32 {
        u32::from_le_bytes([self.0[8], self.0[9], self.0[10], self.0[11]])
    }
}

impl SimpleToVerifyInSlice for Vec3 {}

impl<'a> Follow<'a> for Vec3 {
    type Inner = &'a Vec3;

    #[inline(always)]
    unsafe fn follow(buf: &'a [u8], loc: usize) -> Self::Inner {
        unsafe { follow_cast_ref::<Vec3>(buf, loc) }
    }
}

impl Push for Vec3 {
    type Output = Vec3;

    #[inline(always)]
    unsafe fn push(&self, dst: &mut [u8], _written_len: usize) {
        dst.copy_from_slice(&self.0);
    }

    #[inline(always)]
    fn alignment() -> PushAlignment {
        PushAlignment::new(4)
    }
}

impl Verifiable for Vec3 {
    #[inline(always)]
    fn run_verifier(v: &mut Verifier, pos: usize) -> Result<(), InvalidFlatbuffer> {
        v.in_buffer::<Self>(pos)
    }
}

#[derive(Clone, Copy)]
struct Weapon<'a> {
    tab: Table<'a>,
}

impl<'a> Follow<'a> for Weapon<'a> {
    type Inner = Weapon<'a>;

    #[inline(always)]
    unsafe fn follow(buf: &'a [u8], loc: usize) -> Self::Inner {
        Self {
            tab: unsafe { Table::new(buf, loc) },
        }
    }
}

impl<'a> Weapon<'a> {
    #[inline(always)]
    fn name(&self) -> Option<&'a str> {
        unsafe { self.tab.get::<ForwardsUOffset<&str>>(VT_WEAPON_NAME, None) }
    }

    #[inline(always)]
    fn damage(&self) -> i16 {
        unsafe { self.tab.get::<i16>(VT_WEAPON_DAMAGE, Some(0)) }.unwrap()
    }
}

impl Verifiable for Weapon<'_> {
    #[inline(always)]
    fn run_verifier(v: &mut Verifier, pos: usize) -> Result<(), InvalidFlatbuffer> {
        v.visit_table(pos)?
            .visit_field::<ForwardsUOffset<&str>>("name", VT_WEAPON_NAME, true)?
            .visit_field::<i16>("damage", VT_WEAPON_DAMAGE, false)?
            .finish();
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct Monster<'a> {
    tab: Table<'a>,
}

impl<'a> Follow<'a> for Monster<'a> {
    type Inner = Monster<'a>;

    #[inline(always)]
    unsafe fn follow(buf: &'a [u8], loc: usize) -> Self::Inner {
        Self {
            tab: unsafe { Table::new(buf, loc) },
        }
    }
}

impl<'a> Monster<'a> {
    #[inline(always)]
    fn id(&self) -> u32 {
        unsafe { self.tab.get::<u32>(VT_MONSTER_ID, Some(0)) }.unwrap()
    }

    #[inline(always)]
    fn pos(&self) -> Option<&'a Vec3> {
        unsafe { self.tab.get::<Vec3>(VT_MONSTER_POS, None) }
    }

    #[inline(always)]
    fn hp(&self) -> i16 {
        unsafe { self.tab.get::<i16>(VT_MONSTER_HP, Some(100)) }.unwrap()
    }

    #[inline(always)]
    fn mana(&self) -> i16 {
        unsafe { self.tab.get::<i16>(VT_MONSTER_MANA, Some(150)) }.unwrap()
    }

    #[inline(always)]
    fn name(&self) -> Option<&'a str> {
        unsafe { self.tab.get::<ForwardsUOffset<&str>>(VT_MONSTER_NAME, None) }
    }

    #[inline(always)]
    fn inventory(&self) -> Option<Vector<'a, u8>> {
        unsafe {
            self.tab
                .get::<ForwardsUOffset<Vector<'a, u8>>>(VT_MONSTER_INVENTORY, None)
        }
    }

    #[inline(always)]
    fn weapons(&self) -> Option<Vector<'a, ForwardsUOffset<Weapon<'a>>>> {
        unsafe {
            self.tab
                .get::<ForwardsUOffset<Vector<'a, ForwardsUOffset<Weapon<'a>>>>>(
                    VT_MONSTER_WEAPONS,
                    None,
                )
        }
    }

    #[inline(always)]
    fn tags(&self) -> Option<Vector<'a, ForwardsUOffset<&'a str>>> {
        unsafe {
            self.tab
                .get::<ForwardsUOffset<Vector<'a, ForwardsUOffset<&'a str>>>>(VT_MONSTER_TAGS, None)
        }
    }

    #[inline(always)]
    fn equipped_type(&self) -> u8 {
        unsafe { self.tab.get::<u8>(VT_MONSTER_EQUIPPED_TYPE, Some(0)) }.unwrap()
    }

    #[inline(always)]
    fn equipped_as_weapon(&self) -> Option<Weapon<'a>> {
        if self.equipped_type() == EQUIP_WEAPON {
            unsafe { self.tab.get::<ForwardsUOffset<Table<'a>>>(VT_MONSTER_EQUIPPED, None) }
                .map(|t| Weapon { tab: t })
        } else {
            None
        }
    }
}

impl Verifiable for Monster<'_> {
    #[inline(always)]
    fn run_verifier(v: &mut Verifier, pos: usize) -> Result<(), InvalidFlatbuffer> {
        v.visit_table(pos)?
            .visit_field::<u32>("id", VT_MONSTER_ID, false)?
            .visit_field::<Vec3>("pos", VT_MONSTER_POS, false)?
            .visit_field::<i16>("hp", VT_MONSTER_HP, false)?
            .visit_field::<i16>("mana", VT_MONSTER_MANA, false)?
            .visit_field::<ForwardsUOffset<&str>>("name", VT_MONSTER_NAME, true)?
            .visit_field::<ForwardsUOffset<Vector<'_, u8>>>("inventory", VT_MONSTER_INVENTORY, false)?
            .visit_field::<ForwardsUOffset<Vector<'_, ForwardsUOffset<Weapon>>>>(
                "weapons",
                VT_MONSTER_WEAPONS,
                false,
            )?
            .visit_field::<ForwardsUOffset<Vector<'_, ForwardsUOffset<&str>>>>(
                "tags",
                VT_MONSTER_TAGS,
                false,
            )?
            .visit_union::<u8, _>(
                "equipped_type",
                VT_MONSTER_EQUIPPED_TYPE,
                "equipped",
                VT_MONSTER_EQUIPPED,
                false,
                |key, v, pos| match key {
                    EQUIP_WEAPON => {
                        v.verify_union_variant::<ForwardsUOffset<Weapon>>("Weapon", pos)
                    }
                    _ => Ok(()),
                },
            )?
            .finish();
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct MonsterBatch<'a> {
    tab: Table<'a>,
}

impl<'a> Follow<'a> for MonsterBatch<'a> {
    type Inner = MonsterBatch<'a>;

    #[inline(always)]
    unsafe fn follow(buf: &'a [u8], loc: usize) -> Self::Inner {
        Self {
            tab: unsafe { Table::new(buf, loc) },
        }
    }
}

impl<'a> MonsterBatch<'a> {
    #[inline(always)]
    fn batch_id(&self) -> u32 {
        unsafe { self.tab.get::<u32>(VT_BATCH_ID, Some(0)) }.unwrap()
    }

    #[inline(always)]
    fn monsters(&self) -> Option<Vector<'a, ForwardsUOffset<Monster<'a>>>> {
        unsafe {
            self.tab
                .get::<ForwardsUOffset<Vector<'a, ForwardsUOffset<Monster<'a>>>>>(
                    VT_BATCH_MONSTERS,
                    None,
                )
        }
    }
}

impl Verifiable for MonsterBatch<'_> {
    #[inline(always)]
    fn run_verifier(v: &mut Verifier, pos: usize) -> Result<(), InvalidFlatbuffer> {
        v.visit_table(pos)?
            .visit_field::<u32>("batch_id", VT_BATCH_ID, false)?
            .visit_field::<ForwardsUOffset<Vector<'_, ForwardsUOffset<Monster>>>>(
                "monsters",
                VT_BATCH_MONSTERS,
                true,
            )?
            .finish();
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Symmetric Benchmark Workload (Build + Verify + Zero-Copy Read)
// ---------------------------------------------------------------------------

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 {
        return REJECTED;
    }
    if &data[0..4] != b"FBM1" {
        return REJECTED;
    }
    let batch_id = load_u32_le(data, 4);
    let num_recs = load_u32_le(data, 8) as usize;
    if num_recs == 0 {
        return REJECTED;
    }

    // Phase 1: Build complete FlatBuffer bottom-up with vtable deduplication + file_identifier "MONS"
    let mut fbb = FlatBufferBuilder::with_capacity(131072);
    let mut m_offs: Vec<WIPOffset<Monster<'_>>> = Vec::with_capacity(num_recs);
    let mut w_offs: Vec<WIPOffset<Weapon<'_>>> = Vec::with_capacity(8);
    let mut t_offs: Vec<WIPOffset<&[u8]>> = Vec::with_capacity(8);

    let mut pos: usize = 12;
    for _ in 0..num_recs {
        if pos + 10 > n {
            return REJECTED;
        }
        let id = load_u32_le(data, pos);
        let flags = data[pos + 4];
        let equipped_idx = data[pos + 5] as usize;
        let hp = load_i16_le(data, pos + 6);
        let mana = load_i16_le(data, pos + 8);
        pos += 10;

        let has_pos = (flags & 1) != 0;
        let has_eq = (flags & 2) != 0;
        let pos_val = if has_pos {
            if pos + 12 > n {
                return REJECTED;
            }
            let xb = load_u32_le(data, pos);
            let yb = load_u32_le(data, pos + 4);
            let zb = load_u32_le(data, pos + 8);
            pos += 12;
            Some(Vec3::from_raw_bits(xb, yb, zb))
        } else {
            None
        };

        // name
        if pos + 2 > n {
            return REJECTED;
        }
        let name_len = load_u16_le(data, pos) as usize;
        pos += 2;
        if pos + name_len > n {
            return REJECTED;
        }
        let name_off = fbb.create_byte_string(&data[pos..pos + name_len]);
        pos += name_len;

        // inventory [u8]
        if pos + 2 > n {
            return REJECTED;
        }
        let inv_len = load_u16_le(data, pos) as usize;
        pos += 2;
        if pos + inv_len > n {
            return REJECTED;
        }
        let inv_off = fbb.create_vector(&data[pos..pos + inv_len]);
        pos += inv_len;

        // weapons [Weapon]
        if pos + 1 > n {
            return REJECTED;
        }
        let num_weapons = data[pos] as usize;
        pos += 1;
        w_offs.clear();
        for _ in 0..num_weapons {
            if pos + 2 > n {
                return REJECTED;
            }
            let wn_len = load_u16_le(data, pos) as usize;
            pos += 2;
            if pos + wn_len + 2 > n {
                return REJECTED;
            }
            let wn_off = fbb.create_byte_string(&data[pos..pos + wn_len]);
            pos += wn_len;
            let dmg = load_i16_le(data, pos);
            pos += 2;

            let ws = fbb.start_table();
            fbb.push_slot_always::<WIPOffset<_>>(VT_WEAPON_NAME, wn_off);
            fbb.push_slot::<i16>(VT_WEAPON_DAMAGE, dmg, 0);
            let wep = fbb.end_table(ws);
            w_offs.push(WIPOffset::new(wep.value()));
        }
        let weapons_off = fbb.create_vector(&w_offs);

        // tags [string]
        if pos + 1 > n {
            return REJECTED;
        }
        let num_tags = data[pos] as usize;
        pos += 1;
        t_offs.clear();
        for _ in 0..num_tags {
            if pos + 2 > n {
                return REJECTED;
            }
            let tl = load_u16_le(data, pos) as usize;
            pos += 2;
            if pos + tl > n {
                return REJECTED;
            }
            t_offs.push(fbb.create_byte_string(&data[pos..pos + tl]));
            pos += tl;
        }
        let tags_off = fbb.create_vector(&t_offs);

        let eq_valid = has_eq && equipped_idx < num_weapons;
        if has_eq && !eq_valid {
            return REJECTED;
        }

        // Assemble Monster table (exact same field order as Blood kernel)
        let ms = fbb.start_table();
        fbb.push_slot_always::<WIPOffset<_>>(VT_MONSTER_TAGS, tags_off);
        fbb.push_slot_always::<WIPOffset<_>>(VT_MONSTER_WEAPONS, weapons_off);
        fbb.push_slot_always::<WIPOffset<_>>(VT_MONSTER_INVENTORY, inv_off);
        fbb.push_slot_always::<WIPOffset<_>>(VT_MONSTER_NAME, name_off);
        if let Some(ref pval) = pos_val {
            fbb.push_slot_always::<&Vec3>(VT_MONSTER_POS, pval);
        }
        if eq_valid {
            let eq_off = w_offs[equipped_idx].as_union_value();
            fbb.push_slot_always::<WIPOffset<_>>(VT_MONSTER_EQUIPPED, eq_off);
        }
        fbb.push_slot::<u32>(VT_MONSTER_ID, id, 0);
        fbb.push_slot::<i16>(VT_MONSTER_MANA, mana, 150);
        fbb.push_slot::<i16>(VT_MONSTER_HP, hp, 100);
        if eq_valid {
            fbb.push_slot::<u8>(VT_MONSTER_EQUIPPED_TYPE, EQUIP_WEAPON, 0);
        }
        let mon = fbb.end_table(ms);
        m_offs.push(WIPOffset::new(mon.value()));
    }

    if pos != n {
        return REJECTED;
    }

    let monsters_off = fbb.create_vector(&m_offs);
    let bs = fbb.start_table();
    fbb.push_slot_always::<WIPOffset<_>>(VT_BATCH_MONSTERS, monsters_off);
    fbb.push_slot::<u32>(VT_BATCH_ID, batch_id, 0);
    let root_off = fbb.end_table(bs);
    fbb.finish(root_off, Some("MONS"));

    let fb = fbb.finished_data();

    // Phase 2: Full memory-safe verification over the generated FlatBuffer
    if fb.len() < 8 || !buffer_has_identifier(fb, "MONS", false) {
        return REJECTED;
    }
    let opts = VerifierOptions::default();
    let batch = match root_with_opts::<MonsterBatch>(&opts, fb) {
        Ok(b) => b,
        Err(_) => return REJECTED,
    };

    // Phase 3: Zero-copy read of every field folded into FNV-1a 64-bit
    let mut h = FNV_OFFSET;
    h = mix(h, fb.len() as u64);
    h = fold_bytes(h, &fb[4..8]);
    h = mix(h, batch.batch_id() as u64);

    let monsters = match batch.monsters() {
        Some(v) => v,
        None => return REJECTED,
    };
    let mlen = monsters.len();
    h = mix(h, mlen as u64);

    for mi in 0..mlen {
        let m = monsters.get(mi);
        h = mix(h, m.id() as u64);
        h = mix(h, (m.hp() as i64) as u64);
        h = mix(h, (m.mana() as i64) as u64);

        match m.pos() {
            Some(pv) => {
                h = mix(h, 1);
                h = mix(h, pv.x_bits() as u64);
                h = mix(h, pv.y_bits() as u64);
                h = mix(h, pv.z_bits() as u64);
            }
            None => {
                h = mix(h, 0);
            }
        }

        let nm = match m.name() {
            Some(s) => s.as_bytes(),
            None => return REJECTED,
        };
        h = mix(h, nm.len() as u64);
        h = fold_bytes(h, nm);

        let inv: &[u8] = match m.inventory() {
            Some(iv) => iv.bytes(),
            None => &[],
        };
        h = mix(h, inv.len() as u64);
        h = fold_bytes(h, inv);

        if let Some(wvec) = m.weapons() {
            let wlen = wvec.len();
            h = mix(h, wlen as u64);
            for wi in 0..wlen {
                let wt = wvec.get(wi);
                let wn = match wt.name() {
                    Some(s) => s.as_bytes(),
                    None => return REJECTED,
                };
                h = mix(h, wn.len() as u64);
                h = fold_bytes(h, wn);
                h = mix(h, (wt.damage() as i64) as u64);
            }
        } else {
            h = mix(h, 0);
        }

        if let Some(tvec) = m.tags() {
            let tlen = tvec.len();
            h = mix(h, tlen as u64);
            for ti in 0..tlen {
                let tb = tvec.get(ti).as_bytes();
                h = mix(h, tb.len() as u64);
                h = fold_bytes(h, tb);
            }
        } else {
            h = mix(h, 0);
        }

        let eq_t = m.equipped_type();
        h = mix(h, eq_t as u64);
        if eq_t == EQUIP_WEAPON {
            let eq = match m.equipped_as_weapon() {
                Some(w) => w,
                None => return REJECTED,
            };
            let en = match eq.name() {
                Some(s) => s.as_bytes(),
                None => return REJECTED,
            };
            h = mix(h, en.len() as u64);
            h = fold_bytes(h, en);
            h = mix(h, (eq.damage() as i64) as u64);
        }
    }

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
