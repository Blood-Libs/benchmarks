#!/usr/bin/env node
// Deterministic fixture generator for 08-taffy benchmark.
// Produces a compact binary specification (magic "TAF1") of a realistic 300-node
// web dashboard UI tree combining CSS Grid, nested Flexbox (row/col/wrap/grow/shrink),
// Block layout, gap, padding, margin, alignment, and min/max constraints.
// Dimensions are chosen so both desktop (1440x900) and mobile (390x844) viewports
// produce clean integer coordinates with zero .x5 rounding boundary hazards.
// Zero Math.random(), zero wall-clock timestamps.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Enum codes matching blood/kernel.blood and rust/src/kernel.rs
const DISPLAY = { Flex: 0, Grid: 1, Block: 2, FlowRoot: 3 };
const FLEX_DIR = { Row: 0, Column: 1, RowReverse: 2, ColumnReverse: 3 };
const FLEX_WRAP = { NoWrap: 0, Wrap: 1, WrapReverse: 2 };
const ALIGN_ITEMS = { Normal: 0, Start: 1, End: 2, Center: 3, Stretch: 4 };
const JUSTIFY_CONTENT = {
  Normal: 0,
  Start: 1,
  End: 2,
  Center: 3,
  SpaceBetween: 4,
  SpaceAround: 5,
  SpaceEvenly: 6,
};
const ALIGN_CONTENT = { Normal: 0, Start: 1, End: 2, Center: 3, Stretch: 4, SpaceBetween: 5 };
const DIM = { Auto: 0, Length: 1, Percent: 2 };
const TRACK = { Auto: 0, Length: 1, Fr: 2, MinMaxPx1Fr: 3 };

const nodes = [];

function addNode(spec) {
  const idx = nodes.length;
  nodes.push({
    display: spec.display ?? DISPLAY.Flex,
    flexDir: spec.flexDir ?? FLEX_DIR.Row,
    flexWrap: spec.flexWrap ?? FLEX_WRAP.NoWrap,
    alignItems: spec.alignItems ?? ALIGN_ITEMS.Normal,
    justifyContent: spec.justifyContent ?? JUSTIFY_CONTENT.Normal,
    alignContent: spec.alignContent ?? ALIGN_CONTENT.Normal,
    wKind: spec.wKind ?? DIM.Auto,
    wVal: spec.wVal ?? 0,
    hKind: spec.hKind ?? DIM.Auto,
    hVal: spec.hVal ?? 0,
    minWKind: spec.minWKind ?? DIM.Auto,
    minWVal: spec.minWVal ?? 0,
    minHKind: spec.minHKind ?? DIM.Auto,
    minHVal: spec.minHVal ?? 0,
    maxWKind: spec.maxWKind ?? DIM.Auto,
    maxWVal: spec.maxWVal ?? 0,
    maxHKind: spec.maxHKind ?? DIM.Auto,
    maxHVal: spec.maxHVal ?? 0,
    pad: spec.pad ?? [0, 0, 0, 0], // [l, r, t, b]
    mar: spec.mar ?? [0, 0, 0, 0], // [l, r, t, b]
    gap: spec.gap ?? [0, 0],       // [x, y]
    flexGrow: spec.flexGrow ?? 0,
    flexShrink: spec.flexShrink ?? 1,
    gridColSpan: spec.gridColSpan ?? 0,
    gridRowSpan: spec.gridRowSpan ?? 0,
    gridCols: spec.gridCols ?? [], // array of [kind, val]
    gridRows: spec.gridRows ?? [], // array of [kind, val]
    children: spec.children ?? [],
  });
  return idx;
}

function px(n) {
  return { kind: DIM.Length, val: n };
}
function pct(tenths) {
  return { kind: DIM.Percent, val: tenths }; // e.g., 1000 = 100.0%
}

// ---------------------------------------------------------------------------
// Build a 300-node dashboard tree bottom-up (every child index < parent index)
// ---------------------------------------------------------------------------

// 1. Header bar (12 nodes)
const headerLogo = addNode({
  display: DISPLAY.Block,
  wKind: DIM.Length, wVal: 120,
  hKind: DIM.Length, hVal: 36,
  flexShrink: 0,
});
const navItems = [];
for (let i = 0; i < 5; i++) {
  navItems.push(
    addNode({
      display: DISPLAY.Block,
      wKind: DIM.Length, wVal: 72 + (i % 3) * 8,
      hKind: DIM.Length, hVal: 32,
      pad: [8, 8, 4, 4],
    })
  );
}
const headerNav = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Row,
  flexWrap: FLEX_WRAP.Wrap,
  alignItems: ALIGN_ITEMS.Center,
  gap: [8, 8],
  flexGrow: 1,
  children: navItems,
});
const actionBtns = [];
for (let i = 0; i < 4; i++) {
  actionBtns.push(
    addNode({
      display: DISPLAY.Block,
      wKind: DIM.Length, wVal: 36,
      hKind: DIM.Length, hVal: 32,
      flexShrink: 0,
    })
  );
}
const headerActions = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Row,
  alignItems: ALIGN_ITEMS.Center,
  gap: [8, 0],
  flexShrink: 0,
  children: actionBtns,
});
const header = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Row,
  flexWrap: FLEX_WRAP.Wrap,
  justifyContent: JUSTIFY_CONTENT.SpaceBetween,
  alignItems: ALIGN_ITEMS.Center,
  pad: [12, 12, 12, 12],
  gap: [12, 8],
  wKind: DIM.Percent, wVal: 1000,
  children: [headerLogo, headerNav, headerActions],
});

// 2. Sidebar (22 nodes: 1 sidebar + 3 block sections * (1 section + 1 title + 5 links))
const sidebarSections = [];
for (let s = 0; s < 3; s++) {
  const secChildren = [];
  secChildren.push(
    addNode({
      display: DISPLAY.Block,
      wKind: DIM.Percent, wVal: 1000,
      hKind: DIM.Length, hVal: 24,
      mar: [0, 0, 0, 8],
    })
  );
  for (let l = 0; l < 5; l++) {
    secChildren.push(
      addNode({
        display: DISPLAY.Block,
        wKind: DIM.Percent, wVal: 1000,
        hKind: DIM.Length, hVal: 28,
        pad: [8, 8, 4, 4],
        mar: [0, 0, 0, 4],
      })
    );
  }
  sidebarSections.push(
    addNode({
      display: DISPLAY.Block,
      pad: [8, 8, 8, 8],
      mar: [0, 0, 0, 8],
      children: secChildren,
    })
  );
}
const sidebar = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Column,
  pad: [12, 12, 12, 12],
  gap: [0, 8],
  children: sidebarSections,
});

// 3. Content Area -> KPI Grid (28 nodes: 1 grid + 9 cards * 3 nodes)
// 3 columns [1fr, 1fr, 1fr], gap 12:
//   Desktop 1200px -> (1200 - 24)/3 = 392px exact
//   Mobile  150px  -> (150 - 24)/3  = 42px exact
const kpiCards = [];
for (let k = 0; k < 9; k++) {
  const titleLeaf = addNode({
    display: DISPLAY.Block,
    hKind: DIM.Length, hVal: 20,
    wKind: DIM.Percent, wVal: 1000,
  });
  const valLeaf = addNode({
    display: DISPLAY.Block,
    hKind: DIM.Length, hVal: 32,
    wKind: DIM.Percent, wVal: 1000,
  });
  kpiCards.push(
    addNode({
      display: DISPLAY.Flex,
      flexDir: FLEX_DIR.Column,
      justifyContent: JUSTIFY_CONTENT.SpaceBetween,
      pad: [8, 8, 12, 12],
      gap: [0, 8],
      minHKind: DIM.Length, minHVal: 80,
      children: [titleLeaf, valLeaf],
    })
  );
}
const kpiGrid = addNode({
  display: DISPLAY.Grid,
  gridCols: [
    [TRACK.Fr, 1],
    [TRACK.Fr, 1],
    [TRACK.Fr, 1],
  ],
  gap: [12, 12],
  wKind: DIM.Percent, wVal: 1000,
  children: kpiCards,
});

// 4. Content Area -> Analytics Split Grid (42 nodes)
// 2 columns [2fr, 1fr], gap 12:
//   Desktop 1200px -> 792px + 396px exact
//   Mobile  150px  -> 92px + 46px exact
const toolbarPills = [];
for (let i = 0; i < 4; i++) {
  toolbarPills.push(
    addNode({
      display: DISPLAY.Block,
      wKind: DIM.Length, wVal: 48,
      hKind: DIM.Length, hVal: 24,
    })
  );
}
const chartToolbar = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Row,
  flexWrap: FLEX_WRAP.Wrap,
  gap: [8, 8],
  children: toolbarPills,
});
const chartBars = [];
for (let i = 0; i < 12; i++) {
  chartBars.push(
    addNode({
      display: DISPLAY.Block,
      hKind: DIM.Length, hVal: 40 + (i % 6) * 20,
      flexGrow: 1,
      minWKind: DIM.Length, minWVal: 2,
    })
  );
}
const chartArea = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Row,
  alignItems: ALIGN_ITEMS.End,
  gap: [4, 0],
  hKind: DIM.Length, hVal: 180,
  wKind: DIM.Percent, wVal: 1000,
  children: chartBars,
});
const chartPanel = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Column,
  pad: [12, 12, 12, 12],
  gap: [0, 12],
  children: [chartToolbar, chartArea],
});

const feedRows = [];
for (let i = 0; i < 7; i++) {
  const avatar = addNode({
    display: DISPLAY.Block,
    wKind: DIM.Length, wVal: 16,
    hKind: DIM.Length, hVal: 16,
    flexShrink: 0,
  });
  const textBox = addNode({
    display: DISPLAY.Block,
    hKind: DIM.Length, hVal: 24,
    flexGrow: 1,
  });
  feedRows.push(
    addNode({
      display: DISPLAY.Flex,
      flexDir: FLEX_DIR.Row,
      alignItems: ALIGN_ITEMS.Center,
      gap: [8, 0],
      mar: [0, 0, 0, 8],
      children: [avatar, textBox],
    })
  );
}
const activityFeed = addNode({
  display: DISPLAY.Block,
  pad: [8, 8, 12, 12],
  children: feedRows,
});

const analyticsGrid = addNode({
  display: DISPLAY.Grid,
  gridCols: [
    [TRACK.Fr, 2],
    [TRACK.Fr, 1],
  ],
  gap: [12, 12],
  wKind: DIM.Percent, wVal: 1000,
  children: [chartPanel, activityFeed],
});

// 5. Content Area -> Product Cards Flex-Wrap Gallery (129 nodes: 1 + 16 cards * 8 nodes)
// Card width 288px, min_width 150px, max_width 320px, gap 16px:
//   Desktop 1200px -> 4 cards/row: 4*288 + 3*16 = 1200px exact (288px each)
//   Mobile  150px  -> 1 card/row: 150px exact
// Inside each card (pad 12/12): inner width 264 (desktop) or 126 (mobile).
// Action row (gap 8) with 2 grow=1 buttons: (264-8)/2 = 128px exact, (126-8)/2 = 59px exact!
const galleryCards = [];
for (let c = 0; c < 16; c++) {
  const thumb = addNode({
    display: DISPLAY.Block,
    wKind: DIM.Percent, wVal: 1000,
    hKind: DIM.Length, hVal: 96,
  });
  const titleLine = addNode({
    display: DISPLAY.Block,
    wKind: DIM.Percent, wVal: 1000,
    hKind: DIM.Length, hVal: 20,
    mar: [0, 0, 0, 4],
  });
  const subLine = addNode({
    display: DISPLAY.Block,
    wKind: DIM.Percent, wVal: 1000,
    hKind: DIM.Length, hVal: 16,
  });
  const metaBlock = addNode({
    display: DISPLAY.Block,
    pad: [4, 4, 4, 4],
    children: [titleLine, subLine],
  });
  const btnPrimary = addNode({
    display: DISPLAY.Block,
    hKind: DIM.Length, hVal: 32,
    flexGrow: 1,
  });
  const btnSecondary = addNode({
    display: DISPLAY.Block,
    hKind: DIM.Length, hVal: 32,
    flexGrow: 1,
  });
  const actionRow = addNode({
    display: DISPLAY.Flex,
    flexDir: FLEX_DIR.Row,
    gap: [8, 0],
    wKind: DIM.Percent, wVal: 1000,
    children: [btnPrimary, btnSecondary],
  });
  galleryCards.push(
    addNode({
      display: DISPLAY.Flex,
      flexDir: FLEX_DIR.Column,
      wKind: DIM.Length, wVal: 288,
      minWKind: DIM.Length, minWVal: 150,
      maxWKind: DIM.Length, maxWVal: 320,
      flexGrow: 1,
      flexShrink: 1,
      pad: [12, 12, 12, 12],
      gap: [0, 8],
      children: [thumb, metaBlock, actionRow],
    })
  );
}
const gallery = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Row,
  flexWrap: FLEX_WRAP.Wrap,
  justifyContent: JUSTIFY_CONTENT.SpaceBetween,
  alignContent: ALIGN_CONTENT.Start,
  gap: [16, 16],
  wKind: DIM.Percent, wVal: 1000,
  children: galleryCards,
});

// 6. Content Area -> Data Table Grid (42 nodes: 1 grid + 1 spanning header + 8 rows * 5 cells)
// 5 columns [25px, 2fr, 1fr, 2fr, 25px], gap 5:
//   Desktop 1200px -> 1200 - 50 - 20 = 1130 -> 452, 226, 452 exact!
//   Mobile  150px  -> 150 - 50 - 20  = 80   -> 32, 16, 32 exact!
const tableChildren = [];
tableChildren.push(
  addNode({
    display: DISPLAY.Block,
    hKind: DIM.Length, hVal: 36,
    gridColSpan: 5,
  })
);
for (let r = 0; r < 8; r++) {
  for (let col = 0; col < 5; col++) {
    tableChildren.push(
      addNode({
        display: DISPLAY.Block,
        hKind: DIM.Length, hVal: 28,
        pad: [4, 4, 4, 4],
      })
    );
  }
}
const dataTable = addNode({
  display: DISPLAY.Grid,
  gridCols: [
    [TRACK.Length, 25],
    [TRACK.Fr, 2],
    [TRACK.Fr, 1],
    [TRACK.Fr, 2],
    [TRACK.Length, 25],
  ],
  gap: [5, 8],
  wKind: DIM.Percent, wVal: 1000,
  children: tableChildren,
});

// Content Area container
const contentArea = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Column,
  gap: [0, 16],
  children: [kpiGrid, analyticsGrid, gallery, dataTable],
});

// Main Shell Grid: [192px, 1fr], gap 16
//   Desktop: 1408 - 192 - 16 = 1200px exact
//   Mobile:   358 - 192 - 16 = 150px exact
const mainShell = addNode({
  display: DISPLAY.Grid,
  gridCols: [
    [TRACK.Length, 192],
    [TRACK.Fr, 1],
  ],
  gap: [16, 16],
  wKind: DIM.Percent, wVal: 1000,
  children: [sidebar, contentArea],
});

// 7. Footer (21 nodes: 1 footer + 4 columns * (1 col + 4 links))
const footerCols = [];
for (let fc = 0; fc < 4; fc++) {
  const links = [];
  for (let fl = 0; fl < 4; fl++) {
    links.push(
      addNode({
        display: DISPLAY.Block,
        wKind: DIM.Percent, wVal: 1000,
        hKind: DIM.Length, hVal: 20,
      })
    );
  }
  footerCols.push(
    addNode({
      display: DISPLAY.Flex,
      flexDir: FLEX_DIR.Column,
      minWKind: DIM.Length, minWVal: 120,
      flexGrow: 1,
      gap: [0, 4],
      children: links,
    })
  );
}
const footer = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Row,
  flexWrap: FLEX_WRAP.Wrap,
  justifyContent: JUSTIFY_CONTENT.SpaceBetween,
  alignItems: ALIGN_ITEMS.Start,
  pad: [16, 16, 16, 16],
  gap: [16, 12],
  wKind: DIM.Percent, wVal: 1000,
  children: footerCols,
});

// 8. Root node (brings total to exactly 300 nodes!)
const root = addNode({
  display: DISPLAY.Flex,
  flexDir: FLEX_DIR.Column,
  wKind: DIM.Percent, wVal: 1000,
  pad: [16, 16, 16, 16],
  gap: [0, 16],
  children: [header, mainShell, footer],
});

if (nodes.length !== 300) {
  throw new Error(`Expected exactly 300 nodes, got ${nodes.length}`);
}

// ---------------------------------------------------------------------------
// Serialize to compact binary format ("TAF1")
// ---------------------------------------------------------------------------
const out = [];
const pushU8 = (v) => out.push(v & 0xff);
const pushU16 = (v) => {
  out.push(v & 0xff);
  out.push((v >>> 8) & 0xff);
};

// Magic "TAF1"
out.push(0x54, 0x41, 0x46, 0x31);
pushU16(nodes.length);
pushU16(root);

for (let i = 0; i < nodes.length; i++) {
  const n = nodes[i];
  pushU8(n.display);
  pushU8(n.flexDir);
  pushU8(n.flexWrap);
  pushU8(n.alignItems);
  pushU8(n.justifyContent);
  pushU8(n.alignContent);
  pushU8(n.wKind);
  pushU16(n.wVal);
  pushU8(n.hKind);
  pushU16(n.hVal);
  pushU8(n.minWKind);
  pushU16(n.minWVal);
  pushU8(n.minHKind);
  pushU16(n.minHVal);
  pushU8(n.maxWKind);
  pushU16(n.maxWVal);
  pushU8(n.maxHKind);
  pushU16(n.maxHVal);
  for (let k = 0; k < 4; k++) pushU8(n.pad[k]);
  for (let k = 0; k < 4; k++) pushU8(n.mar[k]);
  pushU8(n.gap[0]);
  pushU8(n.gap[1]);
  pushU8(n.flexGrow);
  pushU8(n.flexShrink);
  pushU8(n.gridColSpan);
  pushU8(n.gridRowSpan);

  pushU8(n.gridCols.length);
  for (const [tk, tv] of n.gridCols) {
    pushU8(tk);
    pushU16(tv);
  }

  pushU8(n.gridRows.length);
  for (const [tk, tv] of n.gridRows) {
    pushU8(tk);
    pushU16(tv);
  }

  pushU16(n.children.length);
  for (const cid of n.children) {
    if (cid >= i) throw new Error(`Node ${i} references non-earlier child ${cid}`);
    pushU16(cid);
  }
}

const fixture = Buffer.from(out);
writeFileSync(OUT_PATH, fixture);
const sha = createHash('sha256').update(fixture).digest('hex');
console.log(`08-taffy fixture.bin: ${nodes.length} nodes (root=${root}), ${fixture.length} bytes, sha256=${sha}`);
