# TIK — Instant Gig Payouts on Monad

**[English](#english) · [Türkçe](#türkçe)**

Built for **Monad Blitz Kayseri 2026** (Monad Testnet · Chain ID `10143` · `https://testnet-rpc.monad.xyz` · [MonadVision](https://testnet.monadvision.com)).

> **Prior Work Disclosure (Gate #1):**
> The core gig-escrow concept and Code 1 / Code 2 / End-of-Day QR rules originated from our earlier hackathon prototype.
> **Built fresh at Monad Blitz Kayseri:** Full EVM architecture rewrite in Solidity (`Tik.sol`, `JobEscrow.sol`) with 100% native **`MON`** payments via `msg.value` (no ERC-20 wrapper or approve step), a transparent **5% (`500 bps`) platform fee** on payouts routed to `feeRecipient` (`0xB5eA74Cf4E0F47582D43945384Ac6567e0690F20`, 0% fee on employer refunds), isolated per-job escrow factory for parallel execution, atomic single-transaction settlement, MIP-8 friendly struct packing, `eth_sendRawTransactionSync` synchronous receipt telemetry, simplified TRY ⇄ MON ramp, Hardhat test suite + E2E script, and a clean 10-second Phantom-inspired **TIK** UI.

---

<a id="english"></a>

## English

**Short-term gigs, paid in a tick.** Funds sit inside an isolated per-job `JobEscrow` contract (**5% platform fee** on payouts, **0% fee** on employer refunds) instead of with a middleman. Every worker signs off on their own share before funding is unlocked, and on-site arrival/completion are proven with codes and a QR.

### Quick Start

```bash
# 1. Contracts: compile, test, E2E
cd contracts
npm install
npx hardhat test
npx hardhat run scripts/e2e.ts

# 2. Deploy to local node or Monad Testnet (auto-writes frontend/src/lib/deployments.json)
npm run deploy:local
# or with funded PRIVATE_KEY in contracts/.env:
npm run deploy:monad

# 3. Frontend
cd ../frontend
npm install
npm run dev   # http://localhost:5173
```

---

<a id="türkçe"></a>

## Türkçe

**Kısa işlerde tık diye ödeme.** Para aracıda değil, her iş için ayrı açılan izole `JobEscrow` akıllı kontratında (**ödemelerde %5 platform komisyonu**, işveren iadelerinde **%0**) durur. Tüm çalışanlar kendi payını onaylamadan işveren fonlama yapamaz; varış ve iş sonu ödemesi kod/QR ile kanıtlanır.
