#!/usr/bin/env node
// Deterministic generator for the BVH 3D skeletal motion capture benchmark fixture.
// Emits a dense 26-joint humanoid skeleton with 5 End Sites (81 channels/frame)
// and 480 frames at 120 Hz (`Frame Time: 0.0083333`).
// Every numeric offset and channel value is an exact multiple of 0.125 (1/8) so
// both IEEE-754 f32 and f64 represent every number with zero rounding error.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (fixed seed, zero external entropy).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Quantize to an exact 1/8th step and format cleanly without trailing junk.
function fmtEighth(v) {
  const q = Math.round(v * 8);
  const val = q / 8;
  if (Object.is(val, -0) || q === 0) return '0.0';
  const s = val.toString();
  return s.includes('.') ? s : `${s}.0`;
}

// 26-joint full humanoid skeleton with 5 terminal End Sites:
// Root (6 channels) + 25 child joints (3 channels each) = 81 channels/frame.
const SKELETON = {
  name: 'Hips',
  root: true,
  offset: [0.0, 96.0, 0.0],
  channels: ['Xposition', 'Yposition', 'Zposition', 'Zrotation', 'Xrotation', 'Yrotation'],
  children: [
    {
      name: 'Spine',
      offset: [0.0, 10.5, -0.25],
      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
      children: [
        {
          name: 'Spine1',
          offset: [0.0, 12.25, 0.125],
          channels: ['Zrotation', 'Xrotation', 'Yrotation'],
          children: [
            {
              name: 'Chest',
              offset: [0.25, 14.5, -1.75],
              channels: ['Zrotation', 'Xrotation', 'Yrotation'],
              children: [
                {
                  name: 'Neck',
                  offset: [0.0, 16.75, 0.25],
                  channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                  children: [
                    {
                      name: 'Head',
                      offset: [0.125, 11.5, 3.25],
                      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                      endSite: [0.0, 18.0, 0.5],
                    },
                  ],
                },
                {
                  name: 'LeftCollar',
                  offset: [3.5, 14.25, 0.5],
                  channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                  children: [
                    {
                      name: 'LeftShoulder',
                      offset: [13.25, -2.5, 1.75],
                      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                      children: [
                        {
                          name: 'LeftElbow',
                          offset: [2.5, -25.25, 1.5],
                          channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                          children: [
                            {
                              name: 'LeftForearm',
                              offset: [1.25, -12.5, 0.75],
                              channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                              children: [
                                {
                                  name: 'LeftWrist',
                                  offset: [1.0, -11.75, 0.5],
                                  channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                                  children: [
                                    {
                                      name: 'LeftHand',
                                      offset: [0.75, -6.5, 0.625],
                                      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                                      endSite: [0.5, -8.25, 0.5],
                                    },
                                  ],
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                {
                  name: 'RightCollar',
                  offset: [-3.5, 14.25, 0.5],
                  channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                  children: [
                    {
                      name: 'RightShoulder',
                      offset: [-13.25, -2.5, 1.75],
                      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                      children: [
                        {
                          name: 'RightElbow',
                          offset: [-2.5, -25.25, 1.5],
                          channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                          children: [
                            {
                              name: 'RightForearm',
                              offset: [-1.25, -12.5, 0.75],
                              channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                              children: [
                                {
                                  name: 'RightWrist',
                                  offset: [-1.0, -11.75, 0.5],
                                  channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                                  children: [
                                    {
                                      name: 'RightHand',
                                      offset: [-0.75, -6.5, 0.625],
                                      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                                      endSite: [-0.5, -8.25, 0.5],
                                    },
                                  ],
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      name: 'LeftHip',
      offset: [9.5, -0.25, 2.75],
      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
      children: [
        {
          name: 'LeftKnee',
          offset: [-0.5, -44.25, 0.375],
          channels: ['Zrotation', 'Xrotation', 'Yrotation'],
          children: [
            {
              name: 'LeftAnkle',
              offset: [0.25, -39.5, -3.75],
              channels: ['Zrotation', 'Xrotation', 'Yrotation'],
              children: [
                {
                  name: 'LeftToe',
                  offset: [0.75, -6.25, 12.5],
                  channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                  endSite: [0.25, -1.25, 6.75],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      name: 'RightHip',
      offset: [-9.5, -0.25, 2.75],
      channels: ['Zrotation', 'Xrotation', 'Yrotation'],
      children: [
        {
          name: 'RightKnee',
          offset: [0.5, -44.25, 0.375],
          channels: ['Zrotation', 'Xrotation', 'Yrotation'],
          children: [
            {
              name: 'RightAnkle',
              offset: [-0.25, -39.5, -3.75],
              channels: ['Zrotation', 'Xrotation', 'Yrotation'],
              children: [
                {
                  name: 'RightToe',
                  offset: [-0.75, -6.25, 12.5],
                  channels: ['Zrotation', 'Xrotation', 'Yrotation'],
                  endSite: [-0.25, -1.25, 6.75],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

function emitJoint(node, depth, lines) {
  const pad = '  '.repeat(depth);
  const inner = '  '.repeat(depth + 1);
  lines.push(`${pad}${node.root ? 'ROOT' : 'JOINT'} ${node.name}`);
  lines.push(`${pad}{`);
  lines.push(`${inner}OFFSET ${node.offset.map(fmtEighth).join(' ')}`);
  lines.push(`${inner}CHANNELS ${node.channels.length} ${node.channels.join(' ')}`);
  if (node.children && node.children.length > 0) {
    for (const child of node.children) {
      emitJoint(child, depth + 1, lines);
    }
  } else if (node.endSite) {
    const esInner = '  '.repeat(depth + 2);
    lines.push(`${inner}End Site`);
    lines.push(`${inner}{`);
    lines.push(`${esInner}OFFSET ${node.endSite.map(fmtEighth).join(' ')}`);
    lines.push(`${inner}}`);
  }
  lines.push(`${pad}}`);
}

function countMeta(node) {
  let joints = 1;
  let channels = node.channels.length;
  let endSites = node.endSite ? 1 : 0;
  if (node.children) {
    for (const c of node.children) {
      const m = countMeta(c);
      joints += m.joints;
      channels += m.channels;
      endSites += m.endSites;
    }
  }
  return { joints, channels, endSites };
}

function buildFixture() {
  const lines = ['HIERARCHY'];
  emitJoint(SKELETON, 0, lines);

  const meta = countMeta(SKELETON);
  const NUM_FRAMES = 480;
  const FRAME_TIME = '0.0083333';

  lines.push('MOTION');
  lines.push(`Frames: ${NUM_FRAMES}`);
  lines.push(`Frame Time: ${FRAME_TIME}`);

  const rng = mulberry32(0x223b_70ca);
  const phases = new Array(meta.channels);
  const amps = new Array(meta.channels);
  const freqs = new Array(meta.channels);
  for (let c = 0; c < meta.channels; c++) {
    phases[c] = rng() * Math.PI * 2;
    freqs[c] = 1 + Math.floor(rng() * 4);
    if (c < 3) {
      amps[c] = c === 1 ? 6.0 : 48.0;
    } else {
      amps[c] = 15.0 + rng() * 65.0;
    }
  }

  for (let f = 0; f < NUM_FRAMES; f++) {
    const t = (f / NUM_FRAMES) * Math.PI * 2;
    const row = new Array(meta.channels);
    for (let c = 0; c < meta.channels; c++) {
      const noise = (rng() - 0.5) * 1.5;
      let val;
      if (c === 0) {
        val = -32.0 + (f / NUM_FRAMES) * 64.0 + Math.sin(t * 2 + phases[c]) * 4.0 + noise;
      } else if (c === 1) {
        val = 96.0 + Math.sin(t * 4 + phases[c]) * amps[c] + noise * 0.5;
      } else if (c === 2) {
        val = -120.0 + (f / NUM_FRAMES) * 240.0 + Math.cos(t * 2 + phases[c]) * 6.0 + noise;
      } else {
        val = Math.sin(t * freqs[c] + phases[c]) * amps[c]
          + Math.cos(t * (freqs[c] + 1) * 0.5 + phases[c]) * (amps[c] * 0.25)
          + noise;
      }
      row[c] = fmtEighth(val);
    }
    lines.push(row.join(' '));
  }

  const content = lines.join('\n') + '\n';
  return { content, meta, numFrames: NUM_FRAMES };
}

const { content, meta, numFrames } = buildFixture();
const buf = Buffer.from(content, 'utf8');
writeFileSync(OUT_PATH, buf);
console.log(
  `wrote ${OUT_PATH}: ${buf.length} bytes (${(buf.length / 1024).toFixed(2)} KiB), `
  + `${meta.joints} joints, ${meta.endSites} end sites, ${meta.channels} channels/frame, `
  + `${numFrames} frames (${numFrames * meta.channels} motion values)`
);
