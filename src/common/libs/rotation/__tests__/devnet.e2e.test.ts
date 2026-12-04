/**
 * Key rotation on XRPL devnet, end to end, with the app's own rotation code.
 * Skipped unless XAMAN_DEVNET_E2E=1: it funds a faucet account and takes about a minute.
 *
 *   XAMAN_DEVNET_E2E=1 npx jest src/common/libs/rotation/__tests__/devnet.e2e.test.ts --coverage=false
 */
import https from 'https';
import * as AccountLib from 'xrpl-accountlib';
import { derive, generate } from 'xrpl-accountlib';

import { createNetworkDefinitions } from '@common/libs/ledger/utils/normalizeDefinitions';

import { buildRotationBatch, TxJson } from '../batch';
import { entropyFromFamilySeed, rotationKeySigner } from '../derive';
import { enableKeyRotation } from '../enable';
import { findLiveKey, rotationState, isLiveKeyExposed } from '../liveKey';

const RPC = 'https://s.devnet.rippletest.net:51234';
const FAUCET = 'https://faucet.devnet.rippletest.net/accounts';
const RUN = process.env.XAMAN_DEVNET_E2E === '1';

const post = (url: string, body: unknown): Promise<any> =>
    new Promise((resolve, reject) => {
        const data = JSON.stringify(body);
        const req = https.request(
            url,
            { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } },
            (res) => {
                let out = '';
                res.on('data', (chunk) => (out += chunk));
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(out));
                    } catch (e) {
                        reject(new Error(`${res.statusCode} ${out.slice(0, 200)}`));
                    }
                });
            },
        );
        req.on('error', reject);
        req.end(data);
    });

const rpc = async (method: string, params: object = {}) => (await post(RPC, { method, params: [params] })).result;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const log: string[] = [];
const note = (line: string) => {
    log.push(line);
    // eslint-disable-next-line no-console
    console.log(line);
};

(RUN ? describe : describe.skip)('key rotation on devnet', () => {
    jest.setTimeout(240_000);

    let definitions: any;
    let networkId: number;

    const outcome = async (hash: string, lastLedger: number) => {
        for (;;) {
            const tx = await rpc('tx', { transaction: hash });
            if (tx?.validated) return { validated: true, result: tx.meta?.TransactionResult as string, tx };
            const { ledger_index } = await rpc('ledger', { ledger_index: 'validated' });
            if (ledger_index > lastLedger) return { validated: false, result: tx?.meta?.TransactionResult as string };
            await sleep(1000);
        }
    };
    const root = async (address: string) => {
        const info = await rpc('account_info', { account: address, ledger_index: 'validated', signer_lists: true });
        return { ...info.account_data, hasSignerList: (info.signer_lists ?? []).length > 0 };
    };
    const lastLedgerSequence = async () => (await rpc('ledger', { ledger_index: 'validated' })).ledger_index + 20;
    const fee = async () => String(Math.max(10, Number((await rpc('fee')).drops.open_ledger_fee)));
    const submit = async (blob: string) => {
        const res = await rpc('submit', { tx_blob: blob });
        note(`  submit: ${res.engine_result ?? JSON.stringify(res).slice(0, 400)} ${res.engine_result_message ?? ''}`);
        return res;
    };
    const sign = (tx: TxJson, signer: any) => {
        const signed = AccountLib.sign(tx as any, signer, definitions) as any;
        return { blob: signed.signedTransaction as string, hash: signed.id as string };
    };

    // One user transaction, wrapped in a rotation Batch signed by the live key.
    const send = async (entropy: Buffer, master: string, userTx: TxJson) => {
        const accountRoot = await root(master);
        const live = findLiveKey(entropy, networkId, master, accountRoot.Sequence, accountRoot.RegularKey);
        const next = findNext(entropy, master, accountRoot.Sequence);
        const lls = await lastLedgerSequence();
        const batch = buildRotationBatch({
            account: master,
            sequence: accountRoot.Sequence,
            fee: await fee(),
            lastLedgerSequence: lls,
            networkId,
            nextKeyAddress: next,
            userTx,
        });
        const { blob, hash } = sign(batch, rotationKeySigner(live));
        note(`Batch ${hash} at Sequence ${accountRoot.Sequence}, signed by key(${live.index}) ${live.address}`);
        await submit(blob);
        const result = await outcome(hash, lls);
        const after = await root(master);
        const inner = (
            await rpc('account_tx', { account: master, ledger_index_min: -1, ledger_index_max: -1, limit: 10 })
        ).transactions
            .filter((t: any) => (t.tx_json ?? t.tx)?.ParentBatchID === hash || t.meta?.ParentBatchID === hash)
            .sort((a: any, b: any) => (a.tx_json ?? a.tx).Sequence - (b.tx_json ?? b.tx).Sequence)
            .map((t: any) => `${(t.tx_json ?? t.tx).TransactionType} ${t.meta.TransactionResult}`);
        note(
            `  outer ${result.result}, ledger ${result.tx?.ledger_index}; inner: ${inner.join(', ') || 'none on ledger'}; ` +
                `Sequence now ${after.Sequence}, RegularKey ${after.RegularKey}`,
        );
        return { hash, result, live, before: accountRoot, after, inner };
    };
    const findNext = (entropy: Buffer, master: string, sequence: number) =>
        // key(T+1), installed by the inner SetRegularKey at T+1
        require('../derive').deriveRotationKey(entropy, networkId, master, sequence + 1).address;

    it('migrates, rotates on every Batch, survives a tec and a ter inner, and recovers from the secret', async () => {
        definitions = createNetworkDefinitions(await rpc('server_definitions'));
        networkId = (await rpc('server_info')).info.network_id;
        note(`devnet network_id ${networkId}, BatchV1_1 ${JSON.stringify((await rpc('feature', { feature: 'BatchV1_1' })))}`);

        // a fresh secret numbers account, funded by the faucet
        const generated = generate.secretNumbers();
        const derived = derive.secretNumbers(generated.secret.secretNumbers!);
        const master = derived.address!;
        const entropy = entropyFromFamilySeed(derived.secret.familySeed!);
        await post(FAUCET, { destination: master });
        for (let i = 0; i < 30 && !(await rpc('account_info', { account: master, ledger_index: 'validated' })).account_data; i++) {
            await sleep(1000);
        }
        note(`account ${master} funded`);

        // migration: SetRegularKey key(S), then disable master, both master signed
        const enabled = await enableKeyRotation({ address: master, type: 'Regular' }, derived, {
            networkId: () => networkId,
            batchEnabled: async () => (await rpc('feature', { feature: 'BatchV1_1' }))?.[Object.keys(await rpc('feature', { feature: 'BatchV1_1' })).find((k) => k !== 'status')!]?.enabled === true,
            root,
            fee,
            lastLedgerSequence,
            storeEntropy: async () => undefined,
            signWithMaster: async (tx) => sign(tx, derived),
            submit,
            outcome: async (hash) => outcome(hash, (await lastLedgerSequence()) + 5),
        });
        note(`migration: SetRegularKey ${enabled.rekeyHash}, AccountSet ${enabled.disableHash}, key(${enabled.keyIndex}) ${enabled.regularKey}`);

        // 1. a Payment that succeeds
        // the faucet account that funded us: funded on devnet
        const funding = (await rpc('account_tx', { account: master, forward: true, limit: 1 })).transactions[0];
        const faucetAccount = (funding.tx_json ?? funding.tx).Account;
        const one = await send(entropy, master, { TransactionType: 'Payment', Account: master, Destination: faucetAccount, Amount: '1' });
        expect(one.result.result).toBe('tesSUCCESS');
        expect(one.inner).toEqual(['SetRegularKey tesSUCCESS', 'Payment tesSUCCESS']);

        // 2. a Payment that fails with a tec code (unfunded destination): still rotates
        const unfunded = generate.familySeed().address!;
        const two = await send(entropy, master, { TransactionType: 'Payment', Account: master, Destination: unfunded, Amount: '1' });
        expect(two.inner).toContain('SetRegularKey tesSUCCESS');
        expect(two.inner).toContain('Payment tecNO_DST_INSUF_XRP');

        // 3. an inner that fails without consuming its Sequence (AMMDeposit to a missing pool)
        const three = await send(entropy, master, {
            TransactionType: 'AMMDeposit',
            Account: master,
            Asset: { currency: 'XRP' },
            Asset2: { currency: 'ZZZ', issuer: faucetAccount },
            Amount: '1000',
            Flags: 0x00080000,
        });
        expect(three.inner).toEqual(['SetRegularKey tesSUCCESS']);
        expect(three.after.Sequence).toBe(three.before.Sequence + 2);

        // 4. the gap: the next Batch is signed by key(T+1) with the Sequence at T+2, and works
        const four = await send(entropy, master, { TransactionType: 'Payment', Account: master, Destination: faucetAccount, Amount: '1' });
        expect(four.inner).toEqual(['SetRegularKey tesSUCCESS', 'Payment tesSUCCESS']);

        // every key signed once and was replaced in the same transaction
        const signers = [one, two, three, four].map((r) => r.live.index);
        expect(new Set(signers).size).toBe(signers.length);
        for (const r of [one, two, three, four]) expect(r.after.RegularKey).not.toBe(r.live.address);

        // recovery from the secret numbers alone
        const recovered = derive.secretNumbers(generated.secret.secretNumbers!);
        const state = rotationState({
            entropy: entropyFromFamilySeed(recovered.secret.familySeed!),
            networkId,
            accountRoot: await root(master),
        });
        expect(state.rotating).toBe(true);
        const txs = (await rpc('account_tx', { account: master, limit: 20 })).transactions;
        expect(state.rotating && isLiveKeyExposed(state.liveKey.publicKey, txs)).toBe(false);
        note(`recovered live key(${state.rotating && state.liveKey.index}) ${state.rotating && state.liveKey.address}, not exposed`);
    });
});
