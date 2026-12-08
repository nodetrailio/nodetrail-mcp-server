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

test('tools/list returns all 8 tools', async () => {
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
    'build_payee_check_request',
  ].sort());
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

// ---- build_payee_check_request (free, local) ------------------------------
async function payeeCall(args) {
  const { body } = await rpc({
    jsonrpc: '2.0',
    id: 20,
    method: 'tools/call',
    params: { name: 'build_payee_check_request', arguments: args },
  });
  return body.result;
}

const SOL_PAYEE = 'CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM';
const EVM_PAYEE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

test('build_payee_check_request is listed with the live description and input schema', async () => {
  const { body } = await rpc({ jsonrpc: '2.0', id: 21, method: 'tools/list' });
  const tool = body.result.tools.find((t) => t.name === 'build_payee_check_request');
  assert.ok(tool, 'build_payee_check_request is listed');
  assert.match(tool.description, /^Free\. Checks a Payee Check request without reading any chain or paying/);
  assert.match(tool.description, /\$0\.02, or \$0\.03 with a token/);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['address', 'chain', 'expected', 'token']);
  assert.deepEqual(tool.inputSchema.required, ['address']);
  assert.equal(tool.inputSchema.additionalProperties, false);
});

test('build_payee_check_request builds a Solana Payee Check URL for $0.02 without calling upstream', async () => {
  const before = stubSeen.length;
  const result = await payeeCall({ address: SOL_PAYEE });
  assert.equal(stubSeen.length, before, 'no upstream request');
  assert.equal(result.isError, false);
  assert.equal(result.structuredContent, undefined);
  assert.deepEqual(JSON.parse(result.content[0].text), {
    valid: true,
    chain: 'solana',
    family: 'solana',
    expected_given: false,
    token_attached: false,
    price_usd: '0.02',
    method: 'GET',
    url: `https://nodetrail.io/api/x402/v1/payee-check?address=${SOL_PAYEE}`,
    next: 'Call that URL with an x402 client. The first response is a 402 quote; sign it and repeat the call with PAYMENT-SIGNATURE.',
  });
});

test('build_payee_check_request prices a request with a token at $0.03 and keeps expected', async () => {
  const result = await payeeCall({
    address: EVM_PAYEE,
    chain: 'base',
    expected: 'x',
    token: EVM_PAYEE.toLowerCase(),
  });
  const built = JSON.parse(result.content[0].text);
  assert.equal(built.valid, true);
  assert.equal(built.chain, 'base');
  assert.equal(built.family, 'evm');
  assert.equal(built.expected_given, true);
  assert.equal(built.token_attached, true);
  assert.equal(built.price_usd, '0.03');
  assert.equal(
    built.url,
    `https://nodetrail.io/api/x402/v1/payee-check?address=${EVM_PAYEE}&chain=base&expected=x&token=${EVM_PAYEE.toLowerCase()}`,
  );
});

test('build_payee_check_request reports invalid addresses, unsupported chains and payee-unsupported chains', async () => {
  const bad = JSON.parse((await payeeCall({ address: 'not-an-address' })).content[0].text);
  assert.deepEqual(bad, {
    valid: false,
    code: 'bad_address',
    message: 'That is not a valid Solana address.',
    note: 'Nothing was read and nothing was charged.',
  });

  const mismatch = JSON.parse((await payeeCall({ address: SOL_PAYEE, token: EVM_PAYEE })).content[0].text);
  assert.equal(mismatch.code, 'bad_address');
  assert.equal(mismatch.message, 'Token part: That is not a valid Solana address.');

  const unknown = JSON.parse((await payeeCall({ address: EVM_PAYEE, chain: 'nope' })).content[0].text);
  assert.equal(unknown.code, 'unsupported_chain');
  assert.match(unknown.message, /"nope" is not offered\.$/);

  const tron = JSON.parse(
    (await payeeCall({ address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', chain: 'tron' })).content[0].text,
  );
  assert.equal(tron.code, 'payee_chain_unsupported');
  assert.equal(tron.message, 'Payee checks read Solana and 0x (EVM) chains in this build.');
});

test('build_payee_check_request resolves chain aliases and chain ids', async () => {
  const bsc = JSON.parse((await payeeCall({ address: EVM_PAYEE, chain: 'bsc' })).content[0].text);
  assert.equal(bsc.chain, 'bnb');
  assert.match(bsc.url, /&chain=bsc$/);
  const id = JSON.parse((await payeeCall({ address: EVM_PAYEE, chain: 8453 })).content[0].text);
  assert.equal(id.chain, 'base');
  const eip = JSON.parse((await payeeCall({ address: EVM_PAYEE, chain: 'eip155:1' })).content[0].text);
  assert.equal(eip.chain, 'ethereum');
});

test('build_payee_check_request without an address returns a tool error', async () => {
  const missing = await payeeCall({});
  assert.equal(missing.isError, true);
  assert.equal(missing.content[0].text, 'Missing required argument: address');
  const blank = await payeeCall({ address: '   ' });
  assert.equal(blank.isError, true);
  assert.equal(blank.content[0].text, 'address is required.');
});
