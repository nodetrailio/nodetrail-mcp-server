// Nodetrail MCP server — a keyless, stateless Streamable HTTP front end for the
// live Nodetrail x402 pay-per-scan API (https://nodetrail.io).
//
// Design rules:
// - The server holds NO keys and NO funds. It never signs or pays anything.
// - On a tool call it forwards the request to the live API. If the caller
//   supplied a `paymentSignature` argument, it is passed through verbatim as
//   the PAYMENT-SIGNATURE header — the caller's own x402 client made it.
// - If the API answers 402, the quote (price + accepts + how to pay) is
//   returned as the tool result so the caller's x402 client can pay and the
//   caller can retry the same tool call with `paymentSignature` set.
// - Mainnet only: the default upstream is https://nodetrail.io. The
//   NODETRAIL_API_BASE environment variable exists for local tests only.
//
// Transport: MCP Streamable HTTP (protocol version 2025-03-26), POST /mcp,
// JSON-RPC 2.0. Dependency-free: plain node:http, Node >= 18.

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { buildPayeeCheckRequest } from './lib/payee-check-request.mjs';

export const PROTOCOL_VERSION = '2025-03-26';
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];
export const SERVER_INFO = { name: 'nodetrail', version: '1.0.0' };
export const DEFAULT_API_BASE = 'https://nodetrail.io';
export const MAX_BODY_BYTES = 1_000_000;
export const DEFAULT_MCP_PATHS = ['/mcp'];
export const SERVERLESS_MCP_PATHS = ['/mcp', '/api/mcp'];

const CHAIN_HINT =
  'Optional chain key (e.g. solana, base, ethereum). If omitted: a 40-character 0x address is read as base, an address containing :: as sui, anything else as solana.';
const PAYMENT_ARG = {
  type: 'string',
  description:
    'Optional. A base64 x402 v2 PAYMENT-SIGNATURE value produced by your own x402 client after paying the 402 quote. Passed through verbatim; this server never creates one.',
};

export const TOOLS = [
  {
    name: 'nodetrail_info',
    description:
      'Free. Lists the live Nodetrail x402 API prices, payment networks and status. No payment needed.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    route: '/api/x402/v1/info',
    queryArgs: [],
  },
  {
    name: 'nodetrail_scan_token',
    description:
      'Quick token scan, $0.01 per call (USDC, x402). Returns on-chain facts and a Low, Elevated or High risk signal for a token mint or contract on 63 chains. Call without paymentSignature to receive the 402 quote, pay it with your own x402 client, then call again with paymentSignature.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Token mint or contract, coin type (Sui) or account (NEAR).' },
        chain: { type: 'string', description: CHAIN_HINT },
        currency: { type: 'string', description: 'XRP Ledger only: currency code when address is an issuer.' },
        paymentSignature: PAYMENT_ARG,
      },
      required: ['address'],
      additionalProperties: false,
    },
    route: '/api/x402/v1/scan/token',
    queryArgs: ['address', 'chain', 'currency'],
  },
  {
    name: 'nodetrail_scan_wallet',
    description:
      'Quick wallet scan, $0.02 per call (USDC, x402). Returns on-chain facts and a Low, Elevated or High risk signal for a wallet. Works on solana, base, tron, sui, near, xrpl, ton, hedera, cardano, aptos, movement, injective, stacks, starknet, multiversx, algorand, icp, polkadot, stellar and hyperliquid. Call without paymentSignature to receive the 402 quote, pay it with your own x402 client, then call again with paymentSignature.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Wallet address.' },
        chain: { type: 'string', description: CHAIN_HINT },
        currency: { type: 'string', description: 'XRP Ledger only: currency code when address is an issuer.' },
        paymentSignature: PAYMENT_ARG,
      },
      required: ['address'],
      additionalProperties: false,
    },
    route: '/api/x402/v1/scan/wallet',
    queryArgs: ['address', 'chain', 'currency'],
  },
  {
    name: 'nodetrail_scan_dev',
    description:
      'Deep scan, $0.03 per call (USDC, x402). The quick token read plus the extra checks the chain allows, on any of the 63 chains. Call without paymentSignature to receive the 402 quote, pay it with your own x402 client, then call again with paymentSignature.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Token mint or contract, coin type (Sui) or account (NEAR).' },
        chain: { type: 'string', description: CHAIN_HINT },
        currency: { type: 'string', description: 'XRP Ledger only: currency code when address is an issuer.' },
        paymentSignature: PAYMENT_ARG,
      },
      required: ['address'],
      additionalProperties: false,
    },
    route: '/api/x402/v1/scan/dev',
    queryArgs: ['address', 'chain', 'currency'],
  },
  {
    name: 'nodetrail_scan_trio',
    description:
      'Scan trio, $0.05 per call (USDC, x402): the quick token scan, the quick wallet scan and the deep scan in one payment. The token address feeds the quick and deep legs; the wallet address feeds the wallet leg. Call without paymentSignature to receive the 402 quote, pay it with your own x402 client, then call again with paymentSignature.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Token mint or contract for the quick and deep legs.' },
        wallet: { type: 'string', description: 'Wallet address for the wallet leg.' },
        chain: { type: 'string', description: CHAIN_HINT },
        currency: { type: 'string', description: 'XRP Ledger only: currency code when address is an issuer.' },
        paymentSignature: PAYMENT_ARG,
      },
      required: ['address', 'wallet'],
      additionalProperties: false,
    },
    route: '/api/x402/v1/scan/trio',
    queryArgs: ['address', 'wallet', 'chain', 'currency'],
  },
  {
    name: 'nodetrail_launch_block',
    description:
      'Launch Block check, $0.02 per call (USDC, x402). For a pump.fun coin: who bought in the creation slot and the next two slots, how much supply they took, the dev buy and the first funders. Call without paymentSignature to receive the 402 quote, pay it with your own x402 client, then call again with paymentSignature.',
    inputSchema: {
      type: 'object',
      properties: {
        coin: { type: 'string', description: 'pump.fun token mint.' },
        paymentSignature: PAYMENT_ARG,
      },
      required: ['coin'],
      additionalProperties: false,
    },
    route: '/api/x402/v1/launch-block',
    queryArgs: ['coin'],
  },
  {
    name: 'nodetrail_fee_trail',
    description:
      'Creator Fee-Trail read, $0.05 per call (USDC, x402). For a Solana pump.fun coin or creator wallet: claimed and unclaimed creator fees, and where claimed SOL went next. Pass coin for one coin, or wallet for a creator across their coins. Call without paymentSignature to receive the 402 quote, pay it with your own x402 client, then call again with paymentSignature.',
    inputSchema: {
      type: 'object',
      properties: {
        coin: { type: 'string', description: 'Solana pump.fun coin mint.' },
        wallet: { type: 'string', description: 'Solana creator wallet. Use instead of coin to read that creator across their coins.' },
        claims_limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'How many claim rows to return (1-100, default 25).',
        },
        paymentSignature: PAYMENT_ARG,
      },
      additionalProperties: false,
    },
    route: '/api/x402/v1/fee-trail',
    queryArgs: ['coin', 'wallet', 'claims_limit'],
  },
  {
    name: 'build_payee_check_request',
    description:
      'Free. Checks a Payee Check request without reading any chain or paying: whether the receiving address (and the optional expected address and token) are valid, which chain would be read, the price ($0.02, or $0.03 with a token), and the exact URL to call with an x402 client. The paid check (GET /api/x402/v1/payee-check) returns facts about the receiving address and a character-by-character comparison with the expected address; never a verdict.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'The receiving address you are about to pay.' },
        chain: {
          type: 'string',
          description: 'Chain key: solana or a 0x chain key. Optional for 0x (Base) and base58 (Solana) addresses.',
        },
        expected: {
          type: 'string',
          description:
            "Optional: the address you expected to pay (from the invoice, contract or the payee's own page).",
        },
        token: {
          type: 'string',
          description: 'Optional: the token you are paying in; its quick token facts are attached.',
        },
      },
      required: ['address'],
      additionalProperties: false,
    },
    // Local tool: answered here, no upstream call and no payment.
    local: true,
  },
];

function toolResult(text, extra = {}) {
  return { content: [{ type: 'text', text }], ...extra };
}

async function callTool(tool, args, apiBase, fetchImpl) {
  if (tool.local) {
    const built = buildPayeeCheckRequest(args, DEFAULT_API_BASE);
    if (built.error) return toolResult(built.error, { isError: true });
    return toolResult(JSON.stringify(built, null, 2), { isError: false });
  }
  const url = new URL(tool.route, apiBase);
  for (const key of tool.queryArgs) {
    if (args[key] !== undefined && args[key] !== null && args[key] !== '') {
      url.searchParams.set(key, String(args[key]));
    }
  }
  const headers = { Accept: 'application/json' };
  if (typeof args.paymentSignature === 'string' && args.paymentSignature.length > 0) {
    headers['PAYMENT-SIGNATURE'] = args.paymentSignature;
  }

  let upstream;
  try {
    upstream = await fetchImpl(url, { method: 'GET', headers });
  } catch (err) {
    return toolResult(`The Nodetrail API could not be reached: ${err.message}`, { isError: true });
  }

  const raw = await upstream.text();
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch {
    /* non-JSON upstream body: surface it as text */
  }

  if (upstream.status === 200) {
    const extra = body && typeof body === 'object' ? { structuredContent: body } : {};
    return toolResult(raw, extra);
  }

  if (upstream.status === 402) {
    const headerQuote = upstream.headers.get('payment-required');
    const quote = body && typeof body === 'object' ? body : null;
    const price =
      quote?.price?.usd !== undefined ? `$${quote.price.usd}` : 'the amount in the quote';
    const lines = [
      `Payment required (HTTP 402) for ${tool.name}: ${price} in USDC, paid with the x402 protocol (v2, scheme "exact").`,
      'How to pay and retry:',
      '1. Read the quote below: it lists every payment rail (network, asset, amount, payTo).',
      '2. Pay one rail with your own x402 client (for example @x402/fetch or @x402/axios 2.x, or the Python x402 package 2.x). This server holds no keys and cannot pay for you.',
      `3. Call ${tool.name} again with the same arguments plus paymentSignature set to the base64 PAYMENT-SIGNATURE value from your client.`,
      'You are only charged if the scan is delivered. Repeating a paid request with the same payment within 24 hours returns the same result with no second charge.',
    ];
    if (quote) lines.push('', 'Quote (JSON body):', JSON.stringify(quote, null, 2));
    if (headerQuote) lines.push('', `PAYMENT-REQUIRED header (base64): ${headerQuote}`);
    const extra = quote
      ? { structuredContent: { paymentRequired: true, quote, paymentRequiredHeader: headerQuote } }
      : {};
    return toolResult(lines.join('\n'), extra);
  }

  return toolResult(`The Nodetrail API returned HTTP ${upstream.status}: ${raw}`, { isError: true });
}

async function handleRpc(message, apiBase, fetchImpl) {
  const { id, method, params } = message ?? {};
  const isNotification = id === undefined || id === null;

  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const replyError = (code, text) => ({ jsonrpc: '2.0', id, error: { code, message: text } });

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return replyError(-32602, `Unknown tool: ${params?.name}`);
      const args = params?.arguments ?? {};
      for (const required of tool.inputSchema.required ?? []) {
        if (args[required] === undefined || args[required] === null || args[required] === '') {
          return reply(
            toolResult(`Missing required argument: ${required}`, { isError: true }),
          );
        }
      }
      return reply(await callTool(tool, args, apiBase, fetchImpl));
    }
    default:
      if (isNotification) return null; // notifications need no reply
      return replyError(-32601, `Method not found: ${method}`);
  }
}

export function createMcpServer({ apiBase = DEFAULT_API_BASE, fetchImpl = fetch, mcpPaths = DEFAULT_MCP_PATHS } = {}) {
  let base = String(apiBase);
  while (base.endsWith('/')) {
    base = base.slice(0, -1);
  }
  const allowedPaths = new Set(mcpPaths);
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'nodetrail-mcp', version: SERVER_INFO.version }));
      return;
    }

    if (!allowedPaths.has(url.pathname)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'not_found' }));
      return;
    }

    if (req.method !== 'POST') {
      // Streamable HTTP: this server is stateless and offers no server-initiated stream.
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' });
      res.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
      return;
    }

    let raw = '';
    let bytes = 0;
    req.setEncoding('utf8');
    for await (const chunk of req) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'payload_too_large' }));
        req.destroy();
        return;
      }
      raw += chunk;
    }

    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        }),
      );
      return;
    }

    const response = await handleRpc(message, base, fetchImpl);
    if (response === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
  });
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const apiBase = process.env.NODETRAIL_API_BASE || DEFAULT_API_BASE;
  createMcpServer({ apiBase }).listen(port, () => {
    console.log(`nodetrail-mcp listening on :${port} (upstream ${apiBase})`);
  });
}

// Default export for serverless-style hosting (a plain (req, res) handler):
// one shared, stateless instance behind the export. The upstream base is
// read from the environment at first use, defaulting to the live API.
let sharedServer = null;
export default function handler(req, res) {
  if (!sharedServer) {
    sharedServer = createMcpServer({
      apiBase: process.env.NODETRAIL_API_BASE || DEFAULT_API_BASE,
      mcpPaths: SERVERLESS_MCP_PATHS,
    });
  }
  sharedServer.emit('request', req, res);
}
