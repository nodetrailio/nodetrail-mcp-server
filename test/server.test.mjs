// Tests for the Nodetrail MCP server, run against a local stub of the live API.
// The stub stands in for https://nodetrail.io via NODETRAIL_API_BASE semantics:
// createMcpServer is given the stub base URL, exactly like the env override.
// Run: node --test   (from the mcp-server/ folder)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createMcpServer, TOOLS } from '../server.mjs';

// ---- Stub upstream -------------------------------------------------------
const stubSeen = [];
const stub = createServer((req, res) => {
  const url = new URL(req.url, 'http://stub');
  stubSeen.push({ path: url.pathname, paymentSignature: req.headers['payment-signature'] ?? null });
  if (url.pathname === '/api/x402/v1/info') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'stub-info', prices: { token: '0.01' } }));
    return;
  }
  if (req.headers['payment-signature']) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({ ok: true, paid: true, echoedSignature: req.headers['payment-signature'] }),
    );
    return;
  }
  const quote = {
    ok: false,
    price: { usd: '0.01', atomic: '10000', decimals: 6, asset: 'USDC' },
    x402Version: 2,
    accepts: [{ scheme: 'exact', network: 'eip155:8453' }],
  };
  res.writeHead(402, {
    'Content-Type': 'application/json',
    'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(quote)).toString('base64'),
  });
  res.end(JSON.stringify(quote));
});

// ---- Server under test ---------------------------------------------------
let stubBase;
let mcpBase;
let mcp;

before(async () => {
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  stubBase = `http://127.0.0.1:${stub.address().port}`;
  mcp = createMcpServer({ apiBase: stubBase });
  await new Promise((r) => mcp.listen(0, '127.0.0.1', r));
  mcpBase = `http://127.0.0.1:${mcp.address().port}`;
});

after(async () => {
  await new Promise((r) => mcp.close(r));
  await new Promise((r) => stub.close(r));
});

async function rpc(message) {
  const res = await fetch(`${mcpBase}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(message),
  });
  return { status: res.status, body: res.status === 202 ? null : await res.json() };
}

test('initialize handshake returns protocol 2025-03-26 and server info', async () => {
  const { status, body } = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '0.0.1' },
    },
  });
  assert.equal(status, 200);
  assert.equal(body.result.protocolVersion, '2025-03-26');
  assert.equal(body.result.serverInfo.name, 'nodetrail');
  assert.ok(body.result.capabilities.tools);
});

test('notifications/initialized is accepted with 202 and no body', async () => {
  const { status, body } = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(status, 202);
  assert.equal(body, null);
});

test('ping returns an empty result', async () => {
  const { body } = await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' });
  assert.deepEqual(body.result, {});
});

test('tools/list returns all 7 tools', async () => {
  const { body } = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const names = body.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, TOOLS.map((t) => t.name).sort());
  assert.deepEqual(names, [
    'nodetrail_fee_trail',
    'nodetrail_info',
    'nodetrail_launch_block',
    'nodetrail_scan_dev',
    'nodetrail_scan_token',
    'nodetrail_scan_trio',
    'nodetrail_scan_wallet',
  ]);
  for (const tool of body.result.tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.description.length > 0);
  }
});

test('nodetrail_info proxies the free upstream route', async () => {
  const { body } = await rpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'nodetrail_info', arguments: {} },
  });
  assert.ok(!body.result.isError);
  assert.equal(body.result.structuredContent.service, 'stub-info');
  assert.match(body.result.content[0].text, /stub-info/);
});

test('a paid tool surfaces the 402 quote when unpaid', async () => {
  const { body } = await rpc({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'nodetrail_scan_token', arguments: { address: 'SomeMintAddress' } },
  });
  assert.ok(!body.result.isError, 'a 402 quote is a result, not an error');
  assert.equal(body.result.structuredContent.paymentRequired, true);
  assert.equal(body.result.structuredContent.quote.price.usd, '0.01');
  assert.ok(body.result.structuredContent.paymentRequiredHeader);
  const text = body.result.content[0].text;
  assert.match(text, /Payment required \(HTTP 402\)/);
  assert.match(text, /paymentSignature/);
  assert.match(text, /your own x402 client/);
});

test('a paid tool forwards PAYMENT-SIGNATURE when paymentSignature is given', async () => {
  const { body } = await rpc({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'nodetrail_scan_token',
      arguments: { address: 'SomeMintAddress', paymentSignature: 'test-sig-123' },
    },
  });
  assert.ok(!body.result.isError);
  assert.equal(body.result.structuredContent.paid, true);
  assert.equal(body.result.structuredContent.echoedSignature, 'test-sig-123');
  const seen = stubSeen.filter((s) => s.path === '/api/x402/v1/scan/token');
  assert.equal(seen.at(-1).paymentSignature, 'test-sig-123');
});

test('missing required argument returns a tool error, not a crash', async () => {
  const { body } = await rpc({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'nodetrail_scan_trio', arguments: { address: 'SomeMintAddress' } },
  });
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /wallet/);
});

test('unknown method returns JSON-RPC -32601', async () => {
  const { body } = await rpc({ jsonrpc: '2.0', id: 8, method: 'nope/nope' });
  assert.equal(body.error.code, -32601);
});

test('GET /mcp is 405 (stateless server, no server-initiated stream)', async () => {
  const res = await fetch(`${mcpBase}/mcp`, { method: 'GET' });
  assert.equal(res.status, 405);
});

test('POST /api/mcp is accepted when mcpPaths includes it', async () => {
  const alt = createMcpServer({ apiBase: stubBase, mcpPaths: ['/mcp', '/api/mcp'] });
  await new Promise((r) => alt.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${alt.address().port}`;
  try {
    const res = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.result, {});
  } finally {
    await new Promise((r) => alt.close(r));
  }
});

test('a body larger than MAX_BODY_BYTES is rejected with 413', async () => {
  const { MAX_BODY_BYTES } = await import('../server.mjs');
  const res = await fetch(`${mcpBase}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: 'x'.repeat(MAX_BODY_BYTES + 1),
  });
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.equal(body.error, 'payload_too_large');
});
