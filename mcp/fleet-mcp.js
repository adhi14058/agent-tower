#!/usr/bin/env node
// Fleet MCP (stdio) — a THIN facade over the localhost REST bus (invariant 8/11:
// no logic, no API key, no `claude -p`). Each tool maps args -> one REST call,
// reading the caller's identity (FLEET_SESSION) + FLEET_NOTIFY_URL from env.
//
//   remember(scope,text)        -> POST /api/memory
//   recall(scope,query)         -> GET  /api/memory/:scope
//   propose_preference(text)    -> POST /api/preferences/proposed
//   list_siblings()             -> GET  /api/sessions/:id/siblings
//
// The arg->request mapping is a PURE exported function (toRequest) so it can be
// smoke-tested without the SDK handshake.

const TOOLS = [
  {
    name: 'remember',
    description: 'Capture the single most salient durable fact from this turn into Fleet memory. Use scope:project for whole-repo facts; otherwise scope:feature. (Session scope is removed — memory is a per-turn running log.)',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['feature', 'project'], description: 'How broadly the fact applies.' },
        text: { type: 'string', description: 'The fact to remember (one short line).' },
      },
      required: ['scope', 'text'],
    },
  },
  {
    name: 'recall',
    description: 'Retrieve scoped memory notes matching a query (bounded backlink read). Empty query lists newest notes.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['feature', 'project', 'preferences'] },
        query: { type: 'string', description: 'Keyword to search for (optional).' },
      },
      required: ['scope'],
    },
  },
  {
    name: 'propose_preference',
    description: 'Propose a durable user/workflow preference for later approval.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'list_siblings',
    description: 'List sessions sharing this session’s feature (then project).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'open_picker',
    description: 'Ask the Fleet tower UI to open an overlay for the human: kind "artifact" (link-artifact picker for this session), "gallery", or "vault". A pure UI callback — returns immediately.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['artifact', 'gallery', 'vault'] } }, required: ['kind'] },
  },
  {
    name: 'rename',
    description: 'Rename THIS session to a concise <=5-word label once you understand the task. The server clamps to 5 words. Does not override a name the user set manually.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'A <=5-word label.' } }, required: ['name'] },
  },
];

// PURE: map (toolName, args, env) -> { method, url, body? }. No I/O. Throws on a
// missing/unknown identity so the facade fails loudly rather than silently.
function toRequest(name, args = {}, env = process.env) {
  const session = env.FLEET_SESSION;
  const base = env.FLEET_NOTIFY_URL;
  if (!base) throw new Error('FLEET_NOTIFY_URL not set');
  if (!session) throw new Error('FLEET_SESSION not set');
  switch (name) {
    case 'remember':
      return {
        method: 'POST', url: `${base}/api/memory`,
        body: { sessionId: session, scope: args.scope, text: args.text, createdBy: 'agent' },
      };
    case 'recall': {
      const q = args.query ? `&query=${encodeURIComponent(args.query)}` : '';
      return { method: 'GET', url: `${base}/api/memory/${encodeURIComponent(args.scope)}?sessionId=${encodeURIComponent(session)}${q}` };
    }
    case 'propose_preference':
      return { method: 'POST', url: `${base}/api/preferences/proposed`, body: { sessionId: session, text: args.text } };
    case 'list_siblings':
      return { method: 'GET', url: `${base}/api/sessions/${encodeURIComponent(session)}/siblings` };
    case 'open_picker':
      return { method: 'POST', url: `${base}/api/ui/open-picker`, body: { sessionId: session, kind: args.kind } };
    case 'rename':
      return { method: 'POST', url: `${base}/api/sessions/${encodeURIComponent(session)}/rename`, body: { name: args.name, source: 'agent' } };
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

// Execute a mapped request and return the parsed JSON (facade has no other logic).
async function callRest(name, args, env = process.env) {
  const req = toRequest(name, args, env);
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.body ? { 'content-type': 'application/json' } : undefined,
    body: req.body ? JSON.stringify(req.body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

// Lazy SDK start (kept out of the module's top level so toRequest/callRest are
// importable for the smoke test without the SDK installed or a stdio handshake).
async function main() {
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

  const server = new Server({ name: 'fleet', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const { status, json } = await callRest(name, args || {});
    return { content: [{ type: 'text', text: JSON.stringify(json) }], isError: status >= 400 };
  });

  await server.connect(new StdioServerTransport());
}

module.exports = { TOOLS, toRequest, callRest, main };

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
