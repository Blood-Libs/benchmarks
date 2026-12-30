#!/usr/bin/env node
// Deterministic fixture generator for 10-acp benchmark.
// Produces 600 realistic ACP v1 NDJSON lines (40 full turns x 15 messages/turn)
// covering initialize, session/new, session/prompt, session/update (plan,
// tool_call, tool_call_update, agent_message_chunk), fs/read_text_file,
// session/request_permission, and all corresponding JSON-RPC 2.0 responses
// with both numeric and string request IDs.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'fixture.bin');

const TOOLS = ['read', 'edit', 'execute', 'search'];
const STOP_REASONS = ['end_turn', 'end_turn', 'max_tokens', 'end_turn', 'refusal'];
const MODES = ['code', 'architect', 'ask', 'review'];
const FILES = [
  '/workspace/project/src/parser.rs',
  '/workspace/project/src/engine.blood',
  '/workspace/project/src/index/segment.rs',
  '/workspace/project/Cargo.toml',
  '/workspace/project/README.md',
];

const lines = [];
const TURNS = 40;

for (let t = 0; t < TURNS; t++) {
  const sid = `sess_${String(t + 1).padStart(4, '0')}`;
  const filePath = FILES[t % FILES.length];
  const toolKind = TOOLS[t % TOOLS.length];
  const mode = MODES[t % MODES.length];
  const stopReason = STOP_REASONS[t % STOP_REASONS.length];
  const tcId = `call_${t}_${(t * 7 + 3) % 97}`;
  const msgId = `msg_${t}_assistant`;

  // Mix numeric and string JSON-RPC IDs across turns
  const idInit = t % 2 === 0 ? t * 10 + 1 : `init-${t}`;
  const idNew = t % 2 === 0 ? `new-${t}` : t * 10 + 2;
  const idPrompt = t * 10 + 3;
  const idRead = t % 3 === 0 ? `fs-${t}` : t * 10 + 4;
  const idPerm = t % 2 === 0 ? t * 10 + 5 : `perm-${t}`;

  // 1. Client -> Agent: initialize request
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idInit,
    method: 'initialize',
    params: {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: t % 2 === 0 },
        terminal: t % 3 !== 0,
      },
      clientInfo: { name: 'zed-bench-ide', version: `1.${t % 5}.0` },
    },
  }));

  // 2. Agent -> Client: initialize response
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idInit,
    result: {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: t % 2 === 0,
        promptCapabilities: {
          image: false,
          audio: false,
          embeddedContext: true,
        },
      },
      authMethods: [],
      agentInfo: { name: 'blood-coder-agent', version: '0.26.0' },
    },
  }));

  // 3. Client -> Agent: session/new request
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idNew,
    method: 'session/new',
    params: {
      cwd: `/workspace/project-${t % 8}`,
      mcpServers: [],
    },
  }));

  // 4. Agent -> Client: session/new response
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idNew,
    result: {
      sessionId: sid,
      modes: {
        currentModeId: mode,
        availableModes: [
          { id: 'code', name: 'Code' },
          { id: 'architect', name: 'Architect' },
          { id: 'ask', name: 'Ask' },
          { id: 'review', name: 'Review' },
        ],
      },
    },
  }));

  // 5. Client -> Agent: session/prompt request
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idPrompt,
    method: 'session/prompt',
    params: {
      sessionId: sid,
      prompt: [
        {
          type: 'text',
          text: `Refactor module #${t} in ${filePath}: ensure zero-copy framing and verify deterministic FNV-1a checksum parity.`,
        },
        {
          type: 'resource_link',
          name: `source-${t}`,
          uri: `file://${filePath}`,
          mimeType: 'text/plain',
        },
      ],
    },
  }));

  // 6. Agent -> Client: session/update (plan)
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sid,
      update: {
        sessionUpdate: 'plan',
        entries: [
          { content: `Inspect ${filePath}`, priority: 'high', status: 'completed' },
          { content: `Apply structured patch #${t}`, priority: 'high', status: 'in_progress' },
          { content: 'Run verification suite and confirm parity', priority: 'medium', status: 'pending' },
        ],
      },
    },
  }));

  // 7. Agent -> Client: session/update (tool_call)
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sid,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: tcId,
        title: `Inspecting ${filePath} (step ${t})`,
        kind: toolKind,
        status: 'in_progress',
        locations: [
          { path: filePath, line: (t * 17) % 240 + 1 },
        ],
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: `Scanning AST nodes and buffer lifetimes in ${filePath}`,
            },
          },
        ],
      },
    },
  }));

  // 8. Agent -> Client: fs/read_text_file request
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idRead,
    method: 'fs/read_text_file',
    params: {
      sessionId: sid,
      path: filePath,
      line: (t * 11) % 100 + 1,
      limit: 64,
    },
  }));

  // 9. Client -> Agent: fs/read_text_file response
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idRead,
    result: {
      content: `// snippet ${t} from ${filePath}\npub fn checksum_step(acc: u64, x: u64) -> u64 { (acc ^ x).wrapping_mul(0x100000001b3) }\n`,
    },
  }));

  // 10. Agent -> Client: session/request_permission request
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idPerm,
    method: 'session/request_permission',
    params: {
      sessionId: sid,
      toolCall: {
        toolCallId: tcId,
        title: `Write patch to ${filePath}`,
        kind: 'edit',
        status: 'pending',
      },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow_always', name: 'Always allow edits', kind: 'allow_always' },
        { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
      ],
    },
  }));

  // 11. Client -> Agent: session/request_permission response
  const permOutcome = t % 5 === 4
    ? { outcome: 'cancelled' }
    : { outcome: 'selected', optionId: t % 2 === 0 ? 'allow_once' : 'allow_always' };
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idPerm,
    result: {
      outcome: permOutcome,
    },
  }));

  // 12. Agent -> Client: session/update (tool_call_update with diff)
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sid,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: tcId,
        title: `Patched ${filePath}`,
        status: t % 5 === 4 ? 'failed' : 'completed',
        content: [
          {
            type: 'diff',
            path: filePath,
            oldText: `let cap = ${32 + t};`,
            newText: `let cap = ${64 + t * 2};`,
          },
        ],
      },
    },
  }));

  // 13. Agent -> Client: session/update (agent_message_chunk #1)
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sid,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: msgId,
        content: {
          type: 'text',
          text: `Completed turn ${t}: analyzed ${filePath} under mode ${mode} and updated framing capacity.`,
        },
      },
    },
  }));

  // 14. Agent -> Client: session/update (agent_message_chunk #2)
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sid,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: msgId,
        content: {
          type: 'text',
          text: `All unit invariants and roundtrip wire checks verified for tool call ${tcId}.`,
        },
      },
    },
  }));

  // 15. Agent -> Client: session/prompt response
  lines.push(JSON.stringify({
    jsonrpc: '2.0',
    id: idPrompt,
    result: {
      stopReason: stopReason,
    },
  }));
}

if (lines.length !== 600) {
  throw new Error(`Expected 600 NDJSON lines, got ${lines.length}`);
}

const payload = Buffer.from(lines.join('\n') + '\n', 'utf8');
writeFileSync(OUT, payload);
console.log(`wrote ${OUT} (${payload.length} bytes, ${lines.length} NDJSON lines)`);
