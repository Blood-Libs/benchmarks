#!/usr/bin/env node
// Deterministic fixture generator + independent FNV-1a 64-bit oracle for 191-wayland-wire.
// Produces _bench/191-wayland-wire/fixture.bin (~215 KiB) framed as:
//   [n_docs: u32 LE] followed by n_docs records of [doc_len: u32 LE][utf8_xml_bytes]
//
// Contains 8 realistic Wayland XML protocol specifications covering the core protocol
// and major Linux desktop extensions (wayland, xdg_shell, linux_dmabuf_v1,
// wlr_layer_shell_v1, presentation_time, pointer_gestures_v1, text_input_v3,
// color_management_v1), exercising all 8 Wayland argument types (int, uint, fixed,
// string, object, new_id, array, fd), allow-null, cross-interface enum refs,
// bitfield and hex enums, destructors, since, and deprecated-since attributes.
//
// Deterministic (Mulberry32 PRNG, zero Math.random(), zero Date.now()).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Oracle (exact match to blood/kernel.blood & rust/src/kernel.rs)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function foldStr(h, s) {
  const b = Buffer.from(s, 'utf8');
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return foldStr(mix(h, 1n), opt);
}

function foldOptU32(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return mix(mix(h, 1n), BigInt(opt >>> 0));
}

function foldOptDesc(h, desc) {
  if (!desc) {
    return mix(h, 0n);
  }
  let acc = mix(h, 1n);
  acc = foldOptStr(acc, desc.summary ?? null);
  acc = foldOptStr(acc, desc.body ? desc.body.trim() : null);
  return acc;
}

function foldArg(h, arg) {
  let acc = foldStr(h, arg.name);
  if ((arg.type === 'int' || arg.type === 'uint') && arg.enum) {
    acc = mix(acc, 3n);
    acc = foldStr(acc, arg.enum);
  } else if (arg.type === 'int') {
    acc = mix(acc, 1n);
  } else if (arg.type === 'uint') {
    acc = mix(acc, 2n);
  } else if (arg.type === 'fixed') {
    acc = mix(acc, 4n);
  } else if (arg.type === 'string') {
    acc = mix(acc, 5n);
    acc = mix(acc, arg.allowNull ? 1n : 0n);
  } else if (arg.type === 'object') {
    acc = mix(acc, 6n);
    acc = mix(acc, arg.allowNull ? 1n : 0n);
    acc = foldOptStr(acc, arg.interface ?? null);
  } else if (arg.type === 'new_id') {
    acc = mix(acc, 7n);
    acc = foldOptStr(acc, arg.interface ?? null);
  } else if (arg.type === 'array') {
    acc = mix(acc, 8n);
  } else if (arg.type === 'fd') {
    acc = mix(acc, 9n);
  } else {
    throw new Error(`unknown arg type: ${arg.type}`);
  }
  acc = foldOptStr(acc, arg.summary ?? null);
  return acc;
}

function foldMsg(h, msg) {
  let acc = foldStr(h, msg.name);
  acc = mix(acc, msg.destructor ? 1n : 0n);
  acc = mix(acc, BigInt((msg.since ?? 1) >>> 0));
  acc = foldOptU32(acc, msg.deprecatedSince ?? null);
  acc = foldOptDesc(acc, msg.description ?? null);
  const args = msg.args ?? [];
  acc = mix(acc, BigInt(args.length));
  for (const a of args) {
    acc = foldArg(acc, a);
  }
  return acc;
}

function foldEnum(h, en) {
  let acc = foldStr(h, en.name);
  acc = mix(acc, en.bitfield ? 1n : 0n);
  acc = foldOptDesc(acc, en.description ?? null);
  const entries = en.entries ?? [];
  acc = mix(acc, BigInt(entries.length));
  for (const e of entries) {
    acc = foldStr(acc, e.name);
    acc = mix(acc, BigInt(e.value >>> 0));
    acc = mix(acc, BigInt((e.since ?? 1) >>> 0));
    acc = foldOptStr(acc, e.summary ?? null);
  }
  return acc;
}

function foldProtocol(h, proto) {
  let acc = foldStr(h, proto.name);
  acc = foldOptDesc(acc, proto.description ?? null);
  acc = mix(acc, BigInt(proto.interfaces.length));
  for (const iface of proto.interfaces) {
    acc = foldStr(acc, iface.name);
    acc = mix(acc, BigInt(iface.version >>> 0));
    acc = foldOptDesc(acc, iface.description ?? null);
    const reqs = iface.requests ?? [];
    acc = mix(acc, BigInt(reqs.length));
    for (const r of reqs) acc = foldMsg(acc, r);
    const evs = iface.events ?? [];
    acc = mix(acc, BigInt(evs.length));
    for (const ev of evs) acc = foldMsg(acc, ev);
    const ens = iface.enums ?? [];
    acc = mix(acc, BigInt(ens.length));
    for (const en of ens) acc = foldEnum(acc, en);
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Canonical XML Emitter (clean ASCII text, compatible with wayrs-proto-parser 3.0.2)
// ---------------------------------------------------------------------------

function emitDesc(lines, desc, indent) {
  if (!desc) return;
  const sumAttr = desc.summary !== undefined && desc.summary !== null ? ` summary="${desc.summary}"` : '';
  const body = desc.body ? desc.body.trim() : '';
  if (!body) {
    lines.push(`${indent}<description${sumAttr}/>`);
  } else {
    lines.push(`${indent}<description${sumAttr}>`);
    lines.push(`${indent}  ${body}`);
    lines.push(`${indent}</description>`);
  }
}

function emitMsg(lines, tag, msg, indent) {
  let attrs = ` name="${msg.name}"`;
  if (msg.destructor) attrs += ` type="destructor"`;
  if (msg.since && msg.since > 1) attrs += ` since="${msg.since}"`;
  if (msg.deprecatedSince) attrs += ` deprecated-since="${msg.deprecatedSince}"`;
  lines.push(`${indent}<${tag}${attrs}>`);
  emitDesc(lines, msg.description, indent + '  ');
  for (const a of msg.args ?? []) {
    let aAttrs = ` name="${a.name}" type="${a.type}"`;
    if (a.interface) aAttrs += ` interface="${a.interface}"`;
    if (a.allowNull) aAttrs += ` allow-null="true"`;
    if (a.enum) aAttrs += ` enum="${a.enum}"`;
    if (a.summary) aAttrs += ` summary="${a.summary}"`;
    lines.push(`${indent}  <arg${aAttrs}/>`);
  }
  lines.push(`${indent}</${tag}>`);
}

function emitEnum(lines, en, indent) {
  let attrs = ` name="${en.name}"`;
  if (en.bitfield) attrs += ` bitfield="true"`;
  lines.push(`${indent}<enum${attrs}>`);
  emitDesc(lines, en.description, indent + '  ');
  for (const e of en.entries ?? []) {
    const valStr = e.hex ? `0x${(e.value >>> 0).toString(16)}` : String(e.value >>> 0);
    let eAttrs = ` name="${e.name}" value="${valStr}"`;
    if (e.since && e.since > 1) eAttrs += ` since="${e.since}"`;
    if (e.summary) eAttrs += ` summary="${e.summary}"`;
    lines.push(`${indent}  <entry${eAttrs}/>`);
  }
  lines.push(`${indent}</enum>`);
}

function emitProtocolXml(proto) {
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(`<protocol name="${proto.name}">`);
  if (proto.copyright) {
    lines.push('  <copyright>');
    lines.push(`    ${proto.copyright}`);
    lines.push('  </copyright>');
  }
  emitDesc(lines, proto.description, '  ');
  for (const iface of proto.interfaces) {
    lines.push(`  <interface name="${iface.name}" version="${iface.version}">`);
    emitDesc(lines, iface.description, '    ');
    for (const r of iface.requests ?? []) emitMsg(lines, 'request', r, '    ');
    for (const ev of iface.events ?? []) emitMsg(lines, 'event', ev, '    ');
    for (const en of iface.enums ?? []) emitEnum(lines, en, '    ');
    lines.push('  </interface>');
  }
  lines.push('</protocol>');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Realistic Wayland Protocol Suite Builder (~215 KiB across 8 protocols)
// ---------------------------------------------------------------------------

function makeStandardInterfaces() {
  return [
    {
      name: 'wl_display',
      version: 1,
      description: {
        summary: 'core global object',
        body: 'The core global singleton object managing protocol synchronization, error delivery, and registry discovery across a Wayland client connection.',
      },
      requests: [
        {
          name: 'sync',
          description: {
            summary: 'asynchronous roundtrip',
            body: 'Ask the compositor to emit a done event on the newly allocated wl_callback object after processing all preceding requests in strict FIFO order.',
          },
          args: [{ name: 'callback', type: 'new_id', interface: 'wl_callback', summary: 'callback object for the sync request' }],
        },
        {
          name: 'get_registry',
          description: {
            summary: 'get global registry object',
            body: 'Create a registry object allowing the client to enumerate and bind compositor global interfaces.',
          },
          args: [{ name: 'registry', type: 'new_id', interface: 'wl_registry', summary: 'global registry object' }],
        },
      ],
      events: [
        {
          name: 'error',
          description: {
            summary: 'fatal error event',
            body: 'Emitted by the compositor when a fatal protocol violation occurs on a specific object identifier with a human-readable diagnostic message.',
          },
          args: [
            { name: 'object_id', type: 'object', summary: 'object where the error occurred' },
            { name: 'code', type: 'uint', enum: 'error', summary: 'error code' },
            { name: 'message', type: 'string', summary: 'error description' },
          ],
        },
        {
          name: 'delete_id',
          description: {
            summary: 'acknowledge object ID deletion',
            body: 'Confirm that the server has released the client-allocated object identifier and will send no further events referencing it.',
          },
          args: [{ name: 'id', type: 'uint', summary: 'deleted object ID' }],
        },
      ],
      enums: [
        {
          name: 'error',
          description: { summary: 'global error values', body: 'Protocol error codes applicable to any object.' },
          entries: [
            { name: 'invalid_object', value: 0, summary: 'server could not find object' },
            { name: 'invalid_method', value: 1, summary: 'method does not exist on interface' },
            { name: 'no_memory', value: 2, summary: 'server is out of memory' },
            { name: 'implementation', value: 3, summary: 'compositor implementation error' },
          ],
        },
      ],
    },
    {
      name: 'wl_registry',
      version: 1,
      description: {
        summary: 'global registry object',
        body: 'Singleton object announcing compositor global objects as they appear or disappear during a session.',
      },
      requests: [
        {
          name: 'bind',
          description: { summary: 'bind an object to the display', body: 'Bind a global numeric name to a newly allocated client object using an untyped new_id.' },
          args: [
            { name: 'name', type: 'uint', summary: 'unique numeric name of the global' },
            { name: 'id', type: 'new_id', summary: 'bound object' },
          ],
        },
      ],
      events: [
        {
          name: 'global',
          description: { summary: 'announce global object', body: 'Notify the client that a global object implementing the named interface and version is available.' },
          args: [
            { name: 'name', type: 'uint', summary: 'numeric name of the global object' },
            { name: 'interface', type: 'string', summary: 'interface implemented by the object' },
            { name: 'version', type: 'uint', summary: 'maximum interface version' },
          ],
        },
        {
          name: 'global_remove',
          description: { summary: 'announce removal of global object', body: 'Notify the client that a previously advertised global is no longer available.' },
          args: [{ name: 'name', type: 'uint', summary: 'numeric name of removed global' }],
        },
      ],
      enums: [],
    },
    {
      name: 'wl_callback',
      version: 1,
      description: { summary: 'callback object', body: 'Single-shot synchronization or frame timing callback destroyed upon completion.' },
      requests: [],
      events: [
        {
          name: 'done',
          destructor: true,
          description: { summary: 'done event', body: 'Notify the client that the associated asynchronous request or frame window has completed.' },
          args: [{ name: 'callback_data', type: 'uint', summary: 'request-specific data or millisecond timestamp' }],
        },
      ],
      enums: [],
    },
    {
      name: 'wl_compositor',
      version: 6,
      description: { summary: 'the compositor singleton', body: 'Factory interface creating wl_surface and wl_region instances for compositing client buffers onto outputs.' },
      requests: [
        {
          name: 'create_surface',
          description: { summary: 'create new surface', body: 'Allocate a new wl_surface object ready for buffer attachment and role assignment.' },
          args: [{ name: 'id', type: 'new_id', interface: 'wl_surface', summary: 'the new surface' }],
        },
        {
          name: 'create_region',
          description: { summary: 'create new region', body: 'Allocate a new wl_region for specifying opaque or input hit-test geometry.' },
          args: [{ name: 'id', type: 'new_id', interface: 'wl_region', summary: 'the new region' }],
        },
      ],
      events: [],
      enums: [],
    },
    {
      name: 'wl_shm_pool',
      version: 2,
      description: { summary: 'a shared memory pool', body: 'Encapsulates a shared memory file descriptor from which zero-copy wl_buffer views are carved.' },
      requests: [
        {
          name: 'create_buffer',
          description: { summary: 'create a buffer from the pool', body: 'Create a wl_buffer backed by a byte range inside this shared memory pool.' },
          args: [
            { name: 'id', type: 'new_id', interface: 'wl_buffer', summary: 'buffer to create' },
            { name: 'offset', type: 'int', summary: 'buffer byte offset within the pool' },
            { name: 'width', type: 'int', summary: 'buffer width in pixels' },
            { name: 'height', type: 'int', summary: 'buffer height in pixels' },
            { name: 'stride', type: 'int', summary: 'number of bytes from the beginning of one row to the beginning of the next' },
            { name: 'format', type: 'uint', enum: 'wl_shm.format', summary: 'buffer pixel format' },
          ],
        },
        {
          name: 'destroy',
          destructor: true,
          description: { summary: 'destroy the pool', body: 'Unmap and release the shared memory pool once all active buffers referencing it are destroyed.' },
          args: [],
        },
        {
          name: 'resize',
          description: { summary: 'change the size of the pool mapping', body: 'Expand the backing memory mapping after growing the underlying file descriptor.' },
          args: [{ name: 'size', type: 'int', summary: 'new size of the pool in bytes' }],
        },
      ],
      events: [],
      enums: [],
    },
    {
      name: 'wl_shm',
      version: 2,
      description: { summary: 'shared memory support', body: 'Global singleton providing shared memory pools and enumerating supported pixel formats.' },
      requests: [
        {
          name: 'create_pool',
          description: { summary: 'create a shm pool', body: 'Create a wl_shm_pool from an ancillary file descriptor and initial byte size.' },
          args: [
            { name: 'id', type: 'new_id', interface: 'wl_shm_pool', summary: 'pool to create' },
            { name: 'fd', type: 'fd', summary: 'file descriptor for the pool' },
            { name: 'size', type: 'int', summary: 'pool size in bytes' },
          ],
        },
        {
          name: 'release',
          destructor: true,
          since: 2,
          description: { summary: 'release the shm object', body: 'Tell the server the client no longer needs this wl_shm handle.' },
          args: [],
        },
      ],
      events: [
        {
          name: 'format',
          description: { summary: 'pixel format description', body: 'Advertise a supported DRM FourCC pixel format code.' },
          args: [{ name: 'format', type: 'uint', enum: 'format', summary: 'buffer pixel format' }],
        },
      ],
      enums: [
        {
          name: 'error',
          description: { summary: 'wl_shm error values', body: 'Error codes emitted on wl_shm operations.' },
          entries: [
            { name: 'invalid_format', value: 0, summary: 'buffer format is not known' },
            { name: 'invalid_stride', value: 1, summary: 'invalid size or stride during pool or buffer creation' },
            { name: 'invalid_fd', value: 2, summary: 'mmapping the file descriptor failed' },
          ],
        },
        {
          name: 'format',
          description: { summary: 'pixel formats', body: 'DRM FourCC pixel format identifiers supported by shared memory buffers.' },
          entries: [
            { name: 'argb8888', value: 0, summary: '32-bit ARGB format' },
            { name: 'xrgb8888', value: 1, summary: '32-bit RGB format without alpha' },
            { name: 'c8', value: 0x20203843, hex: true, summary: '8-bit color index format' },
            { name: 'rgb332', value: 0x38424752, hex: true, summary: '8-bit RGB332 format' },
            { name: 'rgb565', value: 0x36314752, hex: true, summary: '16-bit RGB565 format' },
            { name: 'bgr565', value: 0x36314742, hex: true, summary: '16-bit BGR565 format' },
            { name: 'abgr8888', value: 0x34324241, hex: true, summary: '32-bit ABGR format' },
            { name: 'xbgr8888', value: 0x34324258, hex: true, summary: '32-bit XBGR format' },
            { name: 'argb2101010', value: 0x30335241, hex: true, summary: '32-bit 10-bit-per-channel ARGB format' },
            { name: 'abgr2101010', value: 0x30334241, hex: true, summary: '32-bit 10-bit-per-channel ABGR format' },
            { name: 'abgr16161616f', value: 0x48344241, hex: true, summary: '64-bit half-float ABGR format' },
            { name: 'nv12', value: 0x3231564e, hex: true, summary: '2 plane YCbCr 4:2:0 format' },
          ],
        },
      ],
    },
    {
      name: 'wl_buffer',
      version: 1,
      description: { summary: 'content for a wl_surface', body: 'Provides pixel content attached to a wl_surface for presentation.' },
      requests: [
        { name: 'destroy', destructor: true, description: { summary: 'destroy a buffer', body: 'Destroy a buffer after the compositor releases it.' }, args: [] },
      ],
      events: [
        { name: 'release', description: { summary: 'compositor releases buffer', body: 'Sent when this buffer is no longer read by the compositor and may be reused.' }, args: [] },
      ],
      enums: [],
    },
    {
      name: 'wl_surface',
      version: 6,
      description: { summary: 'an onscreen surface', body: 'Rectangular area displaying client buffers, receiving input events, and synchronizing double-buffered state via commit.' },
      requests: [
        { name: 'destroy', destructor: true, description: { summary: 'delete surface', body: 'Deletes the surface and invalidates its object ID.' }, args: [] },
        {
          name: 'attach',
          description: { summary: 'set the surface contents', body: 'Set a buffer as the pending content of this surface.' },
          args: [
            { name: 'buffer', type: 'object', interface: 'wl_buffer', allowNull: true, summary: 'buffer of surface contents' },
            { name: 'x', type: 'int', summary: 'surface-local x coordinate' },
            { name: 'y', type: 'int', summary: 'surface-local y coordinate' },
          ],
        },
        {
          name: 'damage',
          description: { summary: 'mark part of the surface damaged', body: 'Mark a surface-local rectangle as modified since the previous commit.' },
          args: [
            { name: 'x', type: 'int', summary: 'surface-local x coordinate' },
            { name: 'y', type: 'int', summary: 'surface-local y coordinate' },
            { name: 'width', type: 'int', summary: 'width of damage rectangle' },
            { name: 'height', type: 'int', summary: 'height of damage rectangle' },
          ],
        },
        {
          name: 'frame',
          description: { summary: 'request a frame throttling hint', body: 'Request notification when it is an appropriate time to draw a new frame.' },
          args: [{ name: 'callback', type: 'new_id', interface: 'wl_callback', summary: 'callback object for the frame request' }],
        },
        {
          name: 'set_opaque_region',
          description: { summary: 'set opaque region', body: 'Hint to the compositor which region of the surface contains fully opaque pixels.' },
          args: [{ name: 'region', type: 'object', interface: 'wl_region', allowNull: true, summary: 'opaque region of the surface' }],
        },
        {
          name: 'set_input_region',
          description: { summary: 'set input region', body: 'Set the region of the surface capable of receiving pointer and touch input.' },
          args: [{ name: 'region', type: 'object', interface: 'wl_region', allowNull: true, summary: 'input region of the surface' }],
        },
        { name: 'commit', description: { summary: 'commit pending surface state', body: 'Atomically apply all pending double-buffered surface state.' }, args: [] },
        {
          name: 'set_buffer_transform',
          since: 2,
          description: { summary: 'sets the buffer transformation', body: 'Set the output transform applied to the attached buffer contents.' },
          args: [{ name: 'transform', type: 'int', enum: 'wl_output.transform', summary: 'transform for interpreting buffer contents' }],
        },
        {
          name: 'set_buffer_scale',
          since: 3,
          description: { summary: 'sets the buffer scaling factor', body: 'Set integer HiDPI buffer scaling factor for rendering crisp content.' },
          args: [{ name: 'scale', type: 'int', summary: 'positive scale for interpreting buffer contents' }],
        },
        {
          name: 'damage_buffer',
          since: 4,
          description: { summary: 'mark part of the surface damaged using buffer coordinates', body: 'Mark a buffer-local rectangle as damaged prior to commit.' },
          args: [
            { name: 'x', type: 'int', summary: 'buffer-local x coordinate' },
            { name: 'y', type: 'int', summary: 'buffer-local y coordinate' },
            { name: 'width', type: 'int', summary: 'width of damage rectangle' },
            { name: 'height', type: 'int', summary: 'height of damage rectangle' },
          ],
        },
        {
          name: 'offset',
          since: 5,
          description: { summary: 'set the surface contents offset', body: 'Set pending surface offset independently of attach.' },
          args: [
            { name: 'x', type: 'int', summary: 'surface-local x coordinate' },
            { name: 'y', type: 'int', summary: 'surface-local y coordinate' },
          ],
        },
      ],
      events: [
        {
          name: 'enter',
          description: { summary: 'surface enters an output', body: 'Emitted when the surface starts overlapping a given wl_output.' },
          args: [{ name: 'output', type: 'object', interface: 'wl_output', summary: 'output entered by the surface' }],
        },
        {
          name: 'leave',
          description: { summary: 'surface leaves an output', body: 'Emitted when the surface no longer overlaps a given wl_output.' },
          args: [{ name: 'output', type: 'object', interface: 'wl_output', summary: 'output left by the surface' }],
        },
        {
          name: 'preferred_buffer_scale',
          since: 6,
          description: { summary: 'preferred buffer scale for the surface', body: 'Indicate the optimal integer scale factor for the surface.' },
          args: [{ name: 'factor', type: 'int', summary: 'preferred scaling factor' }],
        },
        {
          name: 'preferred_buffer_transform',
          since: 6,
          description: { summary: 'preferred buffer transform for the surface', body: 'Indicate the optimal buffer transform for direct scanout.' },
          args: [{ name: 'transform', type: 'uint', enum: 'wl_output.transform', summary: 'preferred transform' }],
        },
      ],
      enums: [
        {
          name: 'error',
          description: { summary: 'wl_surface error values', body: 'Error codes emitted on wl_surface protocol violations.' },
          entries: [
            { name: 'invalid_scale', value: 0, summary: 'buffer scale value is invalid' },
            { name: 'invalid_transform', value: 1, summary: 'buffer transform value is invalid' },
            { name: 'invalid_size', value: 2, summary: 'buffer size is invalid' },
            { name: 'invalid_offset', value: 3, summary: 'buffer offset is invalid' },
            { name: 'defunct_role_object', value: 4, summary: 'surface was destroyed before its role object' },
          ],
        },
      ],
    },
    {
      name: 'wl_seat',
      version: 9,
      description: { summary: 'group of input devices', body: 'Logical seat grouping keyboard, pointer, and touch input capabilities.' },
      requests: [
        { name: 'get_pointer', description: { summary: 'return pointer object', body: 'Create a wl_pointer object for this seat.' }, args: [{ name: 'id', type: 'new_id', interface: 'wl_pointer', summary: 'seat pointer' }] },
        { name: 'get_keyboard', description: { summary: 'return keyboard object', body: 'Create a wl_keyboard object for this seat.' }, args: [{ name: 'id', type: 'new_id', interface: 'wl_keyboard', summary: 'seat keyboard' }] },
        { name: 'get_touch', description: { summary: 'return touch object', body: 'Create a wl_touch object for this seat.' }, args: [{ name: 'id', type: 'new_id', interface: 'wl_touch', summary: 'seat touch interface' }] },
        { name: 'release', destructor: true, since: 5, description: { summary: 'release the seat object', body: 'Release client resources associated with the wl_seat proxy.' }, args: [] },
      ],
      events: [
        { name: 'capabilities', description: { summary: 'seat capabilities changed', body: 'Bitmask indicating which input devices are currently active on this seat.' }, args: [{ name: 'capabilities', type: 'uint', enum: 'capability', summary: 'capabilities of the seat' }] },
        { name: 'name', since: 2, description: { summary: 'unique identifier for this seat', body: 'Human-readable seat identifier string.' }, args: [{ name: 'name', type: 'string', summary: 'seat identifier' }] },
      ],
      enums: [
        {
          name: 'capability',
          bitfield: true,
          description: { summary: 'seat capability bitmask', body: 'Flags advertising available input device classes.' },
          entries: [
            { name: 'pointer', value: 1, summary: 'the seat has pointer devices' },
            { name: 'keyboard', value: 2, summary: 'the seat has one or more keyboards' },
            { name: 'touch', value: 4, summary: 'the seat has touch devices' },
          ],
        },
      ],
    },
    {
      name: 'wl_pointer',
      version: 9,
      description: { summary: 'pointer input device', body: 'Delivers sub-pixel pointer motion, button clicks, scroll axes, and cursor configuration.' },
      requests: [
        {
          name: 'set_cursor',
          description: { summary: 'set the pointer surface', body: 'Attach a surface as the cursor image with hotspot coordinates.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial of the enter event' },
            { name: 'surface', type: 'object', interface: 'wl_surface', allowNull: true, summary: 'pointer surface' },
            { name: 'hotspot_x', type: 'int', summary: 'surface-local x coordinate' },
            { name: 'hotspot_y', type: 'int', summary: 'surface-local y coordinate' },
          ],
        },
        { name: 'release', destructor: true, since: 3, description: { summary: 'release the pointer object', body: 'Release this wl_pointer object.' }, args: [] },
      ],
      events: [
        {
          name: 'enter',
          description: { summary: 'enter event', body: 'Notification that this seat pointer focus entered a surface.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial number of the enter event' },
            { name: 'surface', type: 'object', interface: 'wl_surface', summary: 'surface entered by the pointer' },
            { name: 'surface_x', type: 'fixed', summary: 'surface-local x coordinate' },
            { name: 'surface_y', type: 'fixed', summary: 'surface-local y coordinate' },
          ],
        },
        {
          name: 'leave',
          description: { summary: 'leave event', body: 'Notification that this seat pointer focus left a surface.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial number of the leave event' },
            { name: 'surface', type: 'object', interface: 'wl_surface', summary: 'surface left by the pointer' },
          ],
        },
        {
          name: 'motion',
          description: { summary: 'pointer motion event', body: 'Notification of sub-pixel pointer motion inside the focused surface.' },
          args: [
            { name: 'time', type: 'uint', summary: 'timestamp with millisecond granularity' },
            { name: 'surface_x', type: 'fixed', summary: 'surface-local x coordinate' },
            { name: 'surface_y', type: 'fixed', summary: 'surface-local y coordinate' },
          ],
        },
        {
          name: 'button',
          description: { summary: 'pointer button event', body: 'Mouse button press and release notifications.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial number of the button event' },
            { name: 'time', type: 'uint', summary: 'timestamp with millisecond granularity' },
            { name: 'button', type: 'uint', summary: 'button that produced the event' },
            { name: 'state', type: 'uint', enum: 'button_state', summary: 'physical state of the button' },
          ],
        },
        {
          name: 'axis',
          description: { summary: 'axis event', body: 'Scroll and other continuous axis notifications.' },
          args: [
            { name: 'time', type: 'uint', summary: 'timestamp with millisecond granularity' },
            { name: 'axis', type: 'uint', enum: 'axis', summary: 'axis type' },
            { name: 'value', type: 'fixed', summary: 'length of vector in surface-local coordinate space' },
          ],
        },
        { name: 'frame', since: 5, description: { summary: 'end of a pointer event sequence', body: 'Indicates the end of a logical group of pointer events.' }, args: [] },
        {
          name: 'axis_discrete',
          since: 5,
          deprecatedSince: 8,
          description: { summary: 'axis click event', body: 'Discrete scroll wheel step information.' },
          args: [
            { name: 'axis', type: 'uint', enum: 'axis', summary: 'axis type' },
            { name: 'discrete', type: 'int', summary: 'number of steps' },
          ],
        },
        {
          name: 'axis_value120',
          since: 8,
          description: { summary: 'axis high-resolution scroll event', body: 'High-resolution scroll wheel angle expressed in 1/120th increments.' },
          args: [
            { name: 'axis', type: 'uint', enum: 'axis', summary: 'axis type' },
            { name: 'value120', type: 'int', summary: 'scroll distance as fraction of 120' },
          ],
        },
      ],
      enums: [
        {
          name: 'button_state',
          description: { summary: 'physical button state', body: 'Describes the physical state of a pointer button.' },
          entries: [
            { name: 'released', value: 0, summary: 'the button is not pressed' },
            { name: 'pressed', value: 1, summary: 'the button is pressed' },
          ],
        },
        {
          name: 'axis',
          description: { summary: 'axis types', body: 'Scroll axis orientations.' },
          entries: [
            { name: 'vertical_scroll', value: 0, summary: 'vertical axis' },
            { name: 'horizontal_scroll', value: 1, summary: 'horizontal axis' },
          ],
        },
      ],
    },
    {
      name: 'wl_keyboard',
      version: 9,
      description: { summary: 'keyboard input device', body: 'Delivers XKB keymaps, key press/release events, modifier state, and repeat rates.' },
      requests: [
        { name: 'release', destructor: true, since: 3, description: { summary: 'release the keyboard object', body: 'Release this wl_keyboard proxy.' }, args: [] },
      ],
      events: [
        {
          name: 'keymap',
          description: { summary: 'keyboard mapping', body: 'Provides a read-only file descriptor containing the keymap description.' },
          args: [
            { name: 'format', type: 'uint', enum: 'keymap_format', summary: 'keymap format' },
            { name: 'fd', type: 'fd', summary: 'keymap file descriptor' },
            { name: 'size', type: 'uint', summary: 'keymap size in bytes' },
          ],
        },
        {
          name: 'enter',
          description: { summary: 'enter event', body: 'Keyboard focus entered a surface with the array of currently depressed keys.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial number of the enter event' },
            { name: 'surface', type: 'object', interface: 'wl_surface', summary: 'surface gaining keyboard focus' },
            { name: 'keys', type: 'array', summary: 'the currently pressed keys' },
          ],
        },
        {
          name: 'leave',
          description: { summary: 'leave event', body: 'Keyboard focus left a surface.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial number of the leave event' },
            { name: 'surface', type: 'object', interface: 'wl_surface', summary: 'surface that lost keyboard focus' },
          ],
        },
        {
          name: 'key',
          description: { summary: 'key event', body: 'A key was pressed or released.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial number of the key event' },
            { name: 'time', type: 'uint', summary: 'timestamp with millisecond granularity' },
            { name: 'key', type: 'uint', summary: 'key that produced the event' },
            { name: 'state', type: 'uint', enum: 'key_state', summary: 'physical state of the key' },
          ],
        },
        {
          name: 'modifiers',
          description: { summary: 'modifier and group state', body: 'Notifies clients that the modifier or active keyboard layout group changed.' },
          args: [
            { name: 'serial', type: 'uint', summary: 'serial number of the modifiers event' },
            { name: 'mods_depressed', type: 'uint', summary: 'depressed modifiers' },
            { name: 'mods_latched', type: 'uint', summary: 'latched modifiers' },
            { name: 'mods_locked', type: 'uint', summary: 'locked modifiers' },
            { name: 'group', type: 'uint', summary: 'keyboard layout' },
          ],
        },
        {
          name: 'repeat_info',
          since: 4,
          description: { summary: 'repeat rate and delay', body: 'Informs the client about the compositor key repeat rate and delay.' },
          args: [
            { name: 'rate', type: 'int', summary: 'the rate of repeating keys in characters per second' },
            { name: 'delay', type: 'int', summary: 'delay in milliseconds since key down until repeating starts' },
          ],
        },
      ],
      enums: [
        {
          name: 'keymap_format',
          description: { summary: 'keyboard mapping format', body: 'Specifies the format of the keymap provided to the client.' },
          entries: [
            { name: 'no_keymap', value: 0, summary: 'no keymap; client must understand how to interpret raw keycodes' },
            { name: 'xkb_v1', value: 1, summary: 'libxkbcommon compatible keymap' },
          ],
        },
        {
          name: 'key_state',
          description: { summary: 'physical key state', body: 'Describes the physical state of a key.' },
          entries: [
            { name: 'released', value: 0, summary: 'key is not pressed' },
            { name: 'pressed', value: 1, summary: 'key is pressed' },
          ],
        },
      ],
    },
    {
      name: 'wl_output',
      version: 4,
      description: { summary: 'compositor output region', body: 'Describes a physical display output including geometry, modes, scale factor, and identity.' },
      requests: [
        { name: 'release', destructor: true, since: 3, description: { summary: 'release the output object', body: 'Tell the server the client no longer uses this output proxy.' }, args: [] },
      ],
      events: [
        {
          name: 'geometry',
          description: { summary: 'properties of the output', body: 'Physical dimensions, subpixel layout, transform, make, and model.' },
          args: [
            { name: 'x', type: 'int', summary: 'x position within global compositor space' },
            { name: 'y', type: 'int', summary: 'y position within global compositor space' },
            { name: 'physical_width', type: 'int', summary: 'width in millimeters of the output' },
            { name: 'physical_height', type: 'int', summary: 'height in millimeters of the output' },
            { name: 'subpixel', type: 'int', enum: 'subpixel', summary: 'subpixel orientation of the output' },
            { name: 'make', type: 'string', summary: 'textual description of the manufacturer' },
            { name: 'model', type: 'string', summary: 'textual description of the model' },
            { name: 'transform', type: 'int', enum: 'transform', summary: 'transform that maps framebuffer to output' },
          ],
        },
        {
          name: 'mode',
          description: { summary: 'advertise available modes for the output', body: 'Describes an available output resolution and refresh rate.' },
          args: [
            { name: 'flags', type: 'uint', enum: 'mode', summary: 'bitfield of mode flags' },
            { name: 'width', type: 'int', summary: 'width of the mode in hardware units' },
            { name: 'height', type: 'int', summary: 'height of the mode in hardware units' },
            { name: 'refresh', type: 'int', summary: 'vertical refresh rate in mHz' },
          ],
        },
        { name: 'done', since: 2, description: { summary: 'sent all information about output', body: 'Marks the end of an atomic burst of output property events.' }, args: [] },
        { name: 'scale', since: 2, description: { summary: 'output scaling properties', body: 'Integer HiDPI scale factor of the output.' }, args: [{ name: 'factor', type: 'int', summary: 'scaling factor of output' }] },
        { name: 'name', since: 4, description: { summary: 'name of this output', body: 'Short connector name such as DP-1 or eDP-1.' }, args: [{ name: 'name', type: 'string', summary: 'output name' }] },
        { name: 'description', since: 4, description: { summary: 'human-readable description of this output', body: 'Descriptive display label suitable for settings UI.' }, args: [{ name: 'description', type: 'string', summary: 'output description' }] },
      ],
      enums: [
        {
          name: 'subpixel',
          description: { summary: 'subpixel geometry information', body: 'Physical arrangement of RGB subpixels.' },
          entries: [
            { name: 'unknown', value: 0, summary: 'unknown geometry' },
            { name: 'none', value: 1, summary: 'no geometry' },
            { name: 'horizontal_rgb', value: 2, summary: 'horizontal RGB' },
            { name: 'horizontal_bgr', value: 3, summary: 'horizontal BGR' },
            { name: 'vertical_rgb', value: 4, summary: 'vertical RGB' },
            { name: 'vertical_bgr', value: 5, summary: 'vertical BGR' },
          ],
        },
        {
          name: 'transform',
          description: { summary: 'transform from framebuffer to output', body: 'Clockwise rotation and flip transforms.' },
          entries: [
            { name: 'normal', value: 0, summary: 'no transform' },
            { name: '90', value: 1, summary: '90 degrees counter-clockwise' },
            { name: '180', value: 2, summary: '180 degrees counter-clockwise' },
            { name: '270', value: 3, summary: '270 degrees counter-clockwise' },
            { name: 'flipped', value: 4, summary: '180 degree flip around vertical axis' },
            { name: 'flipped_90', value: 5, summary: 'flip and rotate 90 degrees' },
            { name: 'flipped_180', value: 6, summary: 'flip and rotate 180 degrees' },
            { name: 'flipped_270', value: 7, summary: 'flip and rotate 270 degrees' },
          ],
        },
        {
          name: 'mode',
          bitfield: true,
          description: { summary: 'mode information', body: 'Bitfield describing output mode properties.' },
          entries: [
            { name: 'current', value: 0x1, hex: true, summary: 'indicates this is the current mode' },
            { name: 'preferred', value: 0x2, hex: true, summary: 'indicates this is the preferred mode' },
          ],
        },
      ],
    },
    {
      name: 'wl_region',
      version: 1,
      description: { summary: 'region interface', body: 'Describes an arbitrary 2D area constructed from union and difference of rectangles.' },
      requests: [
        { name: 'destroy', destructor: true, description: { summary: 'destroy region', body: 'Destroy the region object.' }, args: [] },
        {
          name: 'add',
          description: { summary: 'add rectangle to region', body: 'Add a rectangle to this region.' },
          args: [
            { name: 'x', type: 'int', summary: 'region-local x coordinate' },
            { name: 'y', type: 'int', summary: 'region-local y coordinate' },
            { name: 'width', type: 'int', summary: 'rectangle width' },
            { name: 'height', type: 'int', summary: 'rectangle height' },
          ],
        },
        {
          name: 'subtract',
          description: { summary: 'subtract rectangle from region', body: 'Subtract a rectangle from this region.' },
          args: [
            { name: 'x', type: 'int', summary: 'region-local x coordinate' },
            { name: 'y', type: 'int', summary: 'region-local y coordinate' },
            { name: 'width', type: 'int', summary: 'rectangle width' },
            { name: 'height', type: 'int', summary: 'rectangle height' },
          ],
        },
      ],
      events: [],
      enums: [],
    },
  ];
}

// Deterministic generator for realistic Wayland extension protocols
function buildExtensionProtocol(rng, spec) {
  const argTypes = ['int', 'uint', 'fixed', 'string', 'object', 'array', 'fd'];
  const coreTargets = ['wl_surface', 'wl_output', 'wl_seat', 'wl_buffer', 'wl_region'];
  const interfaces = [];

  for (let ii = 0; ii < spec.interfaceNames.length; ii++) {
    const iname = spec.interfaceNames[ii];
    const maxVer = spec.versions[ii];
    const reqs = [];
    const evs = [];
    const ens = [];

    // Generate 2..3 enums per interface (mix of decimal, hex, bitfield)
    const nEnums = 2 + (rng() % 2);
    for (let ei = 0; ei < nEnums; ei++) {
      const bitfield = ei === 1;
      const ename = ei === 0 ? 'error' : ei === 1 ? 'flags' : 'mode';
      const nEntries = 4 + (rng() % 5);
      const entries = [];
      let entrySince = 1;
      for (let ti = 0; ti < nEntries; ti++) {
        if (ti > 2 && entrySince < maxVer && (rng() % 3 === 0)) entrySince++;
        const val = bitfield ? (1 << ti) >>> 0 : (ei === 2 ? (0x1000 + ti * 0x10) : ti);
        entries.push({
          name: `${ename}_${ti}_${spec.tag}`,
          value: val,
          hex: bitfield || ei === 2,
          since: entrySince,
          summary: `${iname} ${ename} entry ${ti} defining protocol state flag`,
        });
      }
      ens.push({
        name: ename,
        bitfield,
        description: {
          summary: `${iname} ${ename} enumeration`,
          body: `Defines canonical ${bitfield ? 'bitfield flags' : 'discrete values'} negotiated by ${iname} version ${maxVer}.`,
        },
        entries,
      });
    }

    // Generate realistic requests (including factory new_id and destructor)
    const nReqs = spec.reqsPerIface;
    let reqSince = 1;
    for (let ri = 0; ri < nReqs; ri++) {
      if (ri > 1 && reqSince < maxVer && (rng() % 3 === 0)) reqSince++;
      const isDestroy = ri === nReqs - 1;
      const args = [];
      if (!isDestroy) {
        const nArgs = 2 + (rng() % 4);
        let hasNewId = false;
        for (let ai = 0; ai < nArgs; ai++) {
          if (ai === 0 && ri === 0 && ii + 1 < spec.interfaceNames.length && !hasNewId) {
            hasNewId = true;
            args.push({
              name: 'id',
              type: 'new_id',
              interface: spec.interfaceNames[ii + 1],
              summary: `newly created ${spec.interfaceNames[ii + 1]} object`,
            });
            continue;
          }
          const t = argTypes[rng() % argTypes.length];
          const arg = { name: `arg_${ai}_${t}`, type: t, summary: `${t} parameter ${ai} for ${iname} request ${ri}` };
          if (t === 'string') {
            arg.allowNull = (rng() % 2) === 0;
          } else if (t === 'object') {
            arg.allowNull = (rng() % 2) === 0;
            arg.interface = coreTargets[rng() % coreTargets.length];
          } else if (t === 'uint' && (rng() % 2) === 0) {
            arg.enum = ens[1].name;
          }
          args.push(arg);
        }
      }
      reqs.push({
        name: isDestroy ? 'destroy' : `${spec.reqVerbs[ri % spec.reqVerbs.length]}_${ri}`,
        destructor: isDestroy,
        since: reqSince,
        deprecatedSince: !isDestroy && reqSince < maxVer && ri === 1 ? maxVer : null,
        description: {
          summary: isDestroy ? `destroy ${iname} object` : `${iname} request ${ri} operation`,
          body: isDestroy
            ? `Release server and client resources bound to this ${iname} object instance.`
            : `Apply double-buffered protocol state transition ${ri} on ${iname} effective at the next surface commit.`,
        },
        args,
      });
    }

    // Generate realistic events
    const nEvs = spec.evsPerIface;
    let evSince = 1;
    for (let vi = 0; vi < nEvs; vi++) {
      if (vi > 1 && evSince < maxVer && (rng() % 3 === 0)) evSince++;
      const nArgs = 1 + (rng() % 4);
      const args = [];
      for (let ai = 0; ai < nArgs; ai++) {
        const t = argTypes[rng() % argTypes.length];
        const arg = { name: `ev_arg_${ai}`, type: t, summary: `${t} payload field ${ai} emitted by ${iname}` };
        if (t === 'string') {
          arg.allowNull = (rng() % 3) === 0;
        } else if (t === 'object') {
          arg.allowNull = (rng() % 3) === 0;
          arg.interface = coreTargets[rng() % coreTargets.length];
        } else if (t === 'uint' && (rng() % 2) === 0) {
          arg.enum = ens[0].name;
        }
        args.push(arg);
      }
      evs.push({
        name: `${spec.evNouns[vi % spec.evNouns.length]}_${vi}`,
        destructor: false,
        since: evSince,
        deprecatedSince: null,
        description: {
          summary: `${iname} event ${vi} notification`,
          body: `Compositor notification ${vi} reporting updated state, timing, or capability feedback for ${iname}.`,
        },
        args,
      });
    }

    interfaces.push({
      name: iname,
      version: maxVer,
      description: {
        summary: `${spec.title} interface ${iname}`,
        body: `Protocol interface ${iname} belonging to ${spec.name}, supporting up to version ${maxVer} with double-buffered state semantics.`,
      },
      requests: reqs,
      events: evs,
      enums: ens,
    });
  }

  return {
    name: spec.name,
    copyright: `Copyright 2026 Wayland Protocol Benchmark Fixture (${spec.name}, MIT License).`,
    description: {
      summary: spec.title,
      body: `Realistic Wayland XML protocol specification for ${spec.title} used in deterministic parser parity benchmarks.`,
    },
    interfaces,
  };
}

function generateAllProtocols() {
  const rng = makeRng(0x191a574c);
  const protocols = [];

  // Protocol 0: core wayland protocol
  protocols.push({
    name: 'wayland',
    copyright: 'Copyright 2008-2026 Wayland Core Protocol Benchmark Fixture (MIT License).',
    description: {
      summary: 'Wayland core display server protocol',
      body: 'Core interfaces for display synchronization, shared memory buffers, surfaces, input seats, pointers, keyboards, outputs, and regions.',
    },
    interfaces: makeStandardInterfaces(),
  });

  // Protocols 1..7: realistic desktop & compositor extensions (~215 KiB total XML)
  const extSpecs = [
    {
      name: 'xdg_shell',
      tag: 'xdg',
      title: 'XDG desktop window management shell',
      interfaceNames: ['xdg_wm_base', 'xdg_positioner', 'xdg_surface', 'xdg_toplevel', 'xdg_popup'],
      versions: [6, 6, 6, 6, 6],
      reqsPerIface: 6,
      evsPerIface: 4,
      reqVerbs: ['configure', 'set_bounds', 'set_anchor', 'ack_state', 'reposition', 'set_title'],
      evNouns: ['configure', 'state_changed', 'bounds', 'wm_capabilities'],
    },
    {
      name: 'linux_dmabuf_v1',
      tag: 'dmabuf',
      title: 'Linux DMA-BUF zero-copy buffer sharing',
      interfaceNames: ['zwp_linux_dmabuf_v1', 'zwp_linux_buffer_params_v1', 'zwp_linux_dmabuf_feedback_v1'],
      versions: [5, 5, 5],
      reqsPerIface: 5,
      evsPerIface: 5,
      reqVerbs: ['create_params', 'add_plane', 'create_immed', 'get_feedback', 'bind_tranche'],
      evNouns: ['modifier', 'created', 'failed', 'tranche_formats', 'tranche_done'],
    },
    {
      name: 'wlr_layer_shell_v1',
      tag: 'layer',
      title: 'Wlroots desktop layer surfaces shell',
      interfaceNames: ['zwlr_layer_shell_v1', 'zwlr_layer_surface_v1', 'zwlr_layer_exclusivity_v1'],
      versions: [5, 5, 3],
      reqsPerIface: 5,
      evsPerIface: 4,
      reqVerbs: ['get_layer_surface', 'set_size', 'set_anchor', 'set_margin', 'set_layer'],
      evNouns: ['configure', 'closed', 'exclusive_zone', 'keyboard_mode'],
    },
    {
      name: 'presentation_time',
      tag: 'pres',
      title: 'Wayland frame presentation feedback timing',
      interfaceNames: ['wp_presentation', 'wp_presentation_feedback', 'wp_commit_timing_v1'],
      versions: [2, 2, 1],
      reqsPerIface: 4,
      evsPerIface: 4,
      reqVerbs: ['feedback', 'set_timestamp', 'query_clock', 'arm_deadline'],
      evNouns: ['clock_id', 'sync_output', 'presented', 'discarded'],
    },
    {
      name: 'pointer_gestures_v1',
      tag: 'gest',
      title: 'Multi-finger touchpad pointer gestures',
      interfaceNames: ['zwp_pointer_gestures_v1', 'zwp_pointer_gesture_swipe_v1', 'zwp_pointer_gesture_pinch_v1', 'zwp_pointer_gesture_hold_v1'],
      versions: [3, 3, 3, 3],
      reqsPerIface: 4,
      evsPerIface: 4,
      reqVerbs: ['get_swipe', 'get_pinch', 'get_hold', 'configure_axis'],
      evNouns: ['begin', 'update', 'end', 'cancel'],
    },
    {
      name: 'text_input_v3',
      tag: 'ime',
      title: 'Wayland IME text input protocol v3',
      interfaceNames: ['zwp_text_input_manager_v3', 'zwp_text_input_v3', 'zwp_input_popup_surface_v3'],
      versions: [2, 2, 1],
      reqsPerIface: 6,
      evsPerIface: 5,
      reqVerbs: ['enable', 'disable', 'set_surrounding', 'set_content_type', 'set_cursor_rect', 'commit'],
      evNouns: ['enter', 'leave', 'preedit_string', 'commit_string', 'delete_surrounding'],
    },
    {
      name: 'color_management_v1',
      tag: 'color',
      title: 'HDR color management and ICC image descriptions',
      interfaceNames: [
        'wp_color_manager_v1',
        'wp_color_management_output_v1',
        'wp_color_management_surface_v1',
        'wp_image_description_creator_params_v1',
        'wp_image_description_v1',
      ],
      versions: [2, 2, 2, 2, 2],
      reqsPerIface: 5,
      evsPerIface: 4,
      reqVerbs: ['get_output', 'set_primaries', 'set_tf_named', 'set_luminances', 'create_desc'],
      evNouns: ['supported_intent', 'supported_primaries', 'ready', 'failed'],
    },
  ];

  for (const spec of extSpecs) {
    protocols.push(buildExtensionProtocol(rng, spec));
  }

  return protocols;
}

// ---------------------------------------------------------------------------
// Build Binary Framed Fixture & Compute Independent Oracle Checksum
// ---------------------------------------------------------------------------

const protocols = generateAllProtocols();
const xmlBufs = protocols.map((p) => Buffer.from(emitProtocolXml(p), 'utf8'));

let totalLen = 4;
for (const b of xmlBufs) totalLen += 4 + b.length;

const fixture = Buffer.alloc(totalLen);
let pos = 0;
fixture.writeUInt32LE(xmlBufs.length >>> 0, pos);
pos += 4;
for (const b of xmlBufs) {
  fixture.writeUInt32LE(b.length >>> 0, pos);
  pos += 4;
  b.copy(fixture, pos);
  pos += b.length;
}

// Compute FNV-1a 64-bit checksum independently from the structured protocol models
let h = mix(FNV_OFFSET, BigInt(protocols.length));
let totalIfaces = 0;
let totalReqs = 0;
let totalEvs = 0;
let totalEnums = 0;
for (let i = 0; i < protocols.length; i++) {
  h = mix(h, BigInt(xmlBufs[i].length));
  h = foldProtocol(h, protocols[i]);
  for (const iface of protocols[i].interfaces) {
    totalIfaces++;
    totalReqs += (iface.requests ?? []).length;
    totalEvs += (iface.events ?? []).length;
    totalEnums += (iface.enums ?? []).length;
  }
}
h = mix(h, BigInt(protocols.length));
if (h === REJECTED) h ^= 1n;

writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');

console.log(`Wrote ${OUT_PATH}`);
console.log(`Size: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256: ${sha256}`);
console.log(`Docs: ${protocols.length}, Interfaces: ${totalIfaces}, Requests: ${totalReqs}, Events: ${totalEvs}, Enums: ${totalEnums}`);
console.log(`Oracle FNV-1a 64-bit (one_call): 0x${h.toString(16).padStart(16, '0')} (${h.toString(10)})`);
