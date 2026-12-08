// build_payee_check_request — the free, local 8th tool of the Nodetrail MCP server.
//
// It checks a Payee Check request without reading any chain or paying: whether
// the receiving address (and the optional token) are valid for the chain that
// would be read, which chain that is, the price ($0.02, or $0.03 with a token),
// and the exact URL to call GET /api/x402/v1/payee-check with an x402 client.
// It never contacts the upstream API.
//
// The behavior (chain keys and aliases, address checks, messages, output shape
// and URL encoding) mirrors the hosted server at https://nodetrail.io/mcp, as
// observed from its tools/list and free tools/call responses on Dec 8, 2026.

export const PAYEE_CHECK_PATH = '/api/x402/v1/payee-check';

const NOTE = 'Nothing was read and nothing was charged.';
const NEXT =
  'Call that URL with an x402 client. The first response is a 402 quote; sign it and repeat the call with PAYMENT-SIGNATURE.';
const PAYEE_UNSUPPORTED = 'Payee checks read Solana and 0x (EVM) chains in this build.';

// Every paid scan chain, in the order the live "unsupported_chain" message lists them.
export const PAID_CHAINS = [
  'solana', 'ethereum', 'robinhood', 'base', 'arbitrum', 'bnb', 'avalanche', 'sui', 'near', 'xrpl',
  'polygon', 'elysium', 'elysium99901', 'arc', 'xlayer', 'optimism', 'ink', 'monad', 'unichain', 'sei',
  'berachain', 'mantle', 'cronos', 'worldchain', 'sonic', 'linea', 'zksync', 'plasma', 'stable', 'celo',
  'beam', 'scroll', 'taiko', 'katana', 'ronin', 'kaia', 'soneium', 'flare', 'megaeth', 'story',
  'apechain', 'flowevm', 'fuse', 'kava', 'manta', 'metis', 'telos', 'merlin', 'ton', 'tron',
  'cardano', 'aptos', 'movement', 'injective', 'stacks', 'starknet', 'multiversx', 'algorand', 'icp',
  'polkadot', 'stellar', 'hedera', 'hyperliquid',
];

// Canonical chain -> address family.
const FAMILY = {
  solana: 'solana',
  // 0x-address (EVM) chains that Payee Check reads
  ethereum: 'evm', robinhood: 'evm', base: 'evm', arbitrum: 'evm', bnb: 'evm', avalanche: 'evm',
  polygon: 'evm', elysium: 'evm', elysium99901: 'evm', arc: 'evm', xlayer: 'evm', optimism: 'evm',
  ink: 'evm', monad: 'evm', unichain: 'evm', sei: 'evm', berachain: 'evm', mantle: 'evm',
  cronos: 'evm', worldchain: 'evm', sonic: 'evm', linea: 'evm', zksync: 'evm', plasma: 'evm',
  stable: 'evm', celo: 'evm', beam: 'evm', scroll: 'evm', taiko: 'evm', katana: 'evm',
  ronin: 'evm', kaia: 'evm', soneium: 'evm', flare: 'evm', megaeth: 'evm', story: 'evm',
  apechain: 'evm', flowevm: 'evm', fuse: 'evm', kava: 'evm', manta: 'evm', metis: 'evm',
  telos: 'evm', merlin: 'evm',
  // chains paid scans cover, but Payee Check does not read in this build
  tron: 'tron', ton: 'ton', near: 'near', xrpl: 'xrpl', sui: 'hexother', aptos: 'hexother',
  movement: 'hexother', starknet: 'hexother', hedera: 'hedera', hyperliquid: 'hyperliquid',
  icp: 'icp', cardano: 'other', injective: 'other', stacks: 'other', multiversx: 'other',
  algorand: 'other', polkadot: 'other', stellar: 'other',
};

// Name aliases -> canonical chain (lower-cased, trimmed key).
const NAME_ALIASES = {
  sol: 'solana',
  eth: 'ethereum',
  arb: 'arbitrum', 'arbitrum-one': 'arbitrum',
  mon: 'monad',
  bsc: 'bnb', bnbchain: 'bnb', 'bnb-chain': 'bnb',
  avax: 'avalanche', 'avalanche-c': 'avalanche',
  matic: 'polygon', pol: 'polygon', 'polygon-pos': 'polygon',
  'robinhood-chain': 'robinhood',
  op: 'optimism',
  era: 'zksync', 'zksync-era': 'zksync',
  bera: 'berachain',
  mnt: 'mantle',
  cro: 'cronos',
  world: 'worldchain', 'world-chain': 'worldchain',
  'x-layer': 'xlayer', okb: 'xlayer',
  scr: 'scroll',
  ron: 'ronin',
  klay: 'kaia', klaytn: 'kaia',
  flr: 'flare',
  flow: 'flowevm', 'flow-evm': 'flowevm',
  ape: 'apechain',
  'story-protocol': 'story',
  'kava-evm': 'kava',
  'manta-pacific': 'manta',
  andromeda: 'metis',
  'telos-evm': 'telos',
  merlinchain: 'merlin',
  kinetiq: 'elysium99901', 'elysium-99901': 'elysium99901',
  'linea-mainnet': 'linea',
  'sonic-mainnet': 'sonic',
  'stable-mainnet': 'stable',
  trx: 'tron',
  xrp: 'xrpl',
  apt: 'aptos', move: 'movement', strk: 'starknet',
  ada: 'cardano', inj: 'injective', stx: 'stacks', egld: 'multiversx', algo: 'algorand',
  dot: 'polkadot', xlm: 'stellar', hbar: 'hedera',
};

// EVM chain ids (decimal) -> canonical chain.
const CHAIN_IDS = {
  1: 'ethereum', 4663: 'robinhood', 8453: 'base', 42161: 'arbitrum', 56: 'bnb', 43114: 'avalanche',
  137: 'polygon', 1339: 'elysium', 99901: 'elysium99901', 5042: 'arc', 196: 'xlayer', 10: 'optimism',
  57073: 'ink', 143: 'monad', 130: 'unichain', 1329: 'sei', 80094: 'berachain', 5000: 'mantle',
  25: 'cronos', 480: 'worldchain', 146: 'sonic', 59144: 'linea', 324: 'zksync', 9745: 'plasma',
  988: 'stable', 42220: 'celo', 4337: 'beam', 534352: 'scroll', 167000: 'taiko', 747474: 'katana',
  2020: 'ronin', 8217: 'kaia', 1868: 'soneium', 14: 'flare', 4326: 'megaeth', 33139: 'apechain',
  747: 'flowevm', 122: 'fuse', 2222: 'kava', 169: 'manta', 1088: 'metis', 40: 'telos', 4200: 'merlin',
};
const HEDERA_CHAIN_ID = '295';

// Family-specific "bad address" messages for chains Payee Check does not read.
const FAMILY_BAD_ADDRESS = {
  tron: 'That is not a valid TRON address (T…, 34 characters).',
  ton: 'That is not a valid TON address (EQ…/UQ… or 0:…).',
  near: 'That is not a valid NEAR account id.',
  xrpl: 'That is not a valid XRP Ledger address.',
  sui: 'Paste a Sui coin type (0x…::module::NAME) for a token scan, or a Sui address (0x…) for a wallet scan.',
  hedera: 'Paste a Hedera token or account ID like 0.0.456858.',
  hyperliquid:
    'Paste a Hyperliquid spot token id (0x followed by 32 hex characters) for a token scan, or a 0x… wallet address for a wallet scan.',
  icp: "Paste an ICRC-1 token's ledger canister ID (like mxzaz-hqaaa-aaaar-qaada-cai) for a token scan, or a principal for a wallet scan.",
};

const APTOS_LIKE_BAD_ADDRESS =
  'Paste a coin type like 0x…::module::NAME, or a fungible-asset address (0x…), for a token scan; a 0x… account for a wallet scan.';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58Decode(text) {
  let n = 0n;
  for (const ch of text) {
    const i = BASE58_ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const body = n === 0n ? [] : hex.match(/../g).map((b) => parseInt(b, 16));
  let zeros = 0;
  while (zeros < text.length && text[zeros] === '1') zeros += 1;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}

export function isSolanaAddress(text) {
  if (typeof text !== 'string' || text.length < 32 || text.length > 44) return false;
  const bytes = base58Decode(text);
  return bytes !== null && bytes.length === 32;
}

export function isEvmAddress(text) {
  return typeof text === 'string' && /^0x[0-9a-fA-F]{40}$/.test(text);
}

// JavaScript-style string conversion for non-string JSON values.
function jsString(value) {
  if (value === undefined) return undefined;
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.map((v) => (v === null || v === undefined ? '' : jsString(v))).join(',');
  if (typeof value === 'object') return '[object Object]';
  return String(value);
}

function truthyString(value) {
  // Mirrors `value ? String(value) : ''`: null, undefined, false, 0 and '' give ''.
  if (!value) return '';
  return jsString(value);
}

function resolveChain(rawChain) {
  // Returns { chain, raw } or { unsupported: true }.
  const raw = jsString(rawChain);
  const key = raw.trim().toLowerCase();
  if (key === '') return null; // no chain given: detect from the address
  let lookup = key;
  const hadEip155 = lookup.startsWith('eip155:');
  if (hadEip155) lookup = lookup.slice('eip155:'.length);
  // After "eip155:" only a decimal chain id is accepted (eip155:base is not offered).
  if (hadEip155 && !/^\d+$/.test(lookup)) return { unsupported: true };
  if (lookup === HEDERA_CHAIN_ID) return { chain: 'hedera', raw };
  if (/^\d+$/.test(lookup)) {
    const byId = CHAIN_IDS[String(Number(lookup))];
    return byId ? { chain: byId, raw } : { unsupported: true };
  }
  if (FAMILY[lookup]) return { chain: lookup, raw };
  if (NAME_ALIASES[lookup]) return { chain: NAME_ALIASES[lookup], raw };
  return { unsupported: true };
}

function invalid(code, message) {
  return { valid: false, code, message, note: NOTE };
}

/**
 * Builds the Payee Check request description. Pure and local: no network call.
 * `args` is the tool's arguments object; `apiBase` is the public API base used
 * in the returned URL (https://nodetrail.io).
 */
export function buildPayeeCheckRequest(args, apiBase = 'https://nodetrail.io') {
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  if (!input.address) {
    // Whitespace-only, false and 0 reach here after the generic required-argument check.
    return { error: 'address is required.' };
  }
  const address = jsString(input.address).trim();
  if (address === '') return { error: 'address is required.' };

  const resolved = input.chain ? resolveChain(input.chain) : null;
  if (resolved && resolved.unsupported) {
    let shown = jsString(input.chain).trim().toLowerCase();
    // A bare HyperEVM chain id is reported under that name.
    if (shown === '999' || shown === 'eip155:999') shown = 'hyperevm';
    return invalid(
      'unsupported_chain',
      `Paid scans cover ${PAID_CHAINS.join(', ')}. "${shown}" is not offered.`,
    );
  }

  let chain;
  if (resolved) {
    chain = resolved.chain;
  } else {
    chain = /^0x/i.test(address) ? 'base' : 'solana';
  }
  const family = FAMILY[chain];

  // Optional token: attached (and priced at $0.03) when non-empty after trimming.
  const token = truthyString(input.token).trim();
  const tokenAttached = token !== '';
  // Optional expected: kept verbatim in the URL; "given" only if not blank.
  const expectedRaw = truthyString(input.expected);
  const expectedGiven = expectedRaw.trim() !== '';

  const badAddress = (message) => invalid('bad_address', message);
  const unsupportedPayee = () => invalid('payee_chain_unsupported', PAYEE_UNSUPPORTED);

  if (family === 'solana' || family === 'evm') {
    const ok = family === 'solana' ? isSolanaAddress(address) : isEvmAddress(address);
    if (!ok) {
      return badAddress(family === 'solana' ? 'That is not a valid Solana address.' : 'That is not a valid 0x address.');
    }
    if (tokenAttached) {
      const tokenOk = family === 'solana' ? isSolanaAddress(token) : isEvmAddress(token);
      if (!tokenOk) {
        return badAddress(
          family === 'solana'
            ? 'Token part: That is not a valid Solana address.'
            : 'Token part: That is not a valid 0x address.',
        );
      }
    }
    const url = new URL(PAYEE_CHECK_PATH, apiBase);
    url.searchParams.set('address', address);
    if (resolved) url.searchParams.set('chain', resolved.raw.trim());
    if (expectedRaw !== '') url.searchParams.set('expected', expectedRaw);
    if (tokenAttached) url.searchParams.set('token', token);
    return {
      valid: true,
      chain,
      family,
      expected_given: expectedGiven,
      token_attached: tokenAttached,
      price_usd: tokenAttached ? '0.03' : '0.02',
      method: 'GET',
      url: url.toString(),
      next: NEXT,
    };
  }

  // Chains that paid scans cover but Payee Check does not read.
  switch (family) {
    case 'tron': {
      const bytes = /^T/.test(address) ? base58Decode(address) : null;
      return bytes && bytes.length === 25 && bytes[0] === 0x41 ? unsupportedPayee() : badAddress(FAMILY_BAD_ADDRESS.tron);
    }
    case 'ton':
      return /^(EQ|UQ)[A-Za-z0-9_-]{46}$/.test(address) || /^-?\d+:[0-9a-fA-F]{64}$/.test(address)
        ? unsupportedPayee()
        : badAddress(FAMILY_BAD_ADDRESS.ton);
    case 'near':
      return /^(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/.test(address) && address.length >= 2 && address.length <= 64
        ? unsupportedPayee()
        : badAddress(FAMILY_BAD_ADDRESS.near);
    case 'xrpl':
      return /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(address) ? unsupportedPayee() : badAddress(FAMILY_BAD_ADDRESS.xrpl);
    case 'hexother': {
      if (chain === 'starknet') {
        if (/^0x[0-9a-fA-F]{1,62}$/.test(address)) return unsupportedPayee();
        return badAddress(
          /^0x[0-9a-fA-F]{63,64}$/i.test(address)
            ? 'That is not a valid Starknet address.'
            : 'Paste a Starknet address (0x…, up to 64 hex characters).',
        );
      }
      if (/^0x[0-9a-fA-F]{1,64}(::[A-Za-z_][A-Za-z0-9_]*::[A-Za-z_][A-Za-z0-9_]*)?$/.test(address)) {
        return unsupportedPayee();
      }
      return badAddress(chain === 'sui' ? FAMILY_BAD_ADDRESS.sui : APTOS_LIKE_BAD_ADDRESS);
    }
    case 'hedera':
      return /^\d+\.\d+\.\d+$/.test(address) ? unsupportedPayee() : badAddress(FAMILY_BAD_ADDRESS.hedera);
    case 'hyperliquid':
      return /^0x[0-9a-fA-F]{32}$/.test(address) ? unsupportedPayee() : badAddress(FAMILY_BAD_ADDRESS.hyperliquid);
    case 'icp':
      return /^[a-z0-9]+(-[a-z0-9]+)+$/.test(address) ? unsupportedPayee() : badAddress(FAMILY_BAD_ADDRESS.icp);
    default: {
      const messages = {
        cardano: 'Paste a Cardano token as policyId.assetNameHex (the 56-character policy id, then the asset name in hex), or an addr1… address for a wallet scan.',
        injective: 'Paste an Injective token: a denom (inj, peggy0x…, ibc/…, factory/inj1…/name) or a CW20 contract (inj1…, 62 characters), or an inj1… address for a wallet scan.',
        stacks: 'Paste a Stacks token contract like SP….token-name (the deployer address, a dot, then the contract name) for a token scan, or an SP… address for a wallet scan.',
        multiversx: 'Paste a MultiversX token ID like USDC-c76f1f for a token scan, or an erd1… address for a wallet scan.',
        algorand: 'Paste the Algorand asset ID (a number, for example 31566704) for a token scan, or a 58-character address for a wallet scan.',
        polkadot: 'Paste an Asset Hub asset ID (a number, for example 1984) for a token scan, or a Polkadot address (starting with 1) for a wallet scan.',
        stellar: 'Paste a Stellar asset as CODE:ISSUER (for example USDC:GA5Z…KZVN) for a token scan, or a G… account for a wallet scan.',
      };
      return badAddress(messages[chain] ?? 'That is not a valid address.');
    }
  }
}
