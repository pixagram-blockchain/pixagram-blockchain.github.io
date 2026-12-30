// ═════════════════════════════════════════════════════════════════════════════
// utils/sentTransaction.js — did a transaction that was sent get into a block?
// ═════════════════════════════════════════════════════════════════════════════
// A request that got no answer is sent again: by dpixa after a broken line or
// a proxy's 504, by utils/api/pixaproxyapi.js after the app moved to another
// node. The transaction goes out as it was signed, so it can't take effect
// twice, but the node's answer is about the second attempt only. "Expired" or
// "duplicate" may stand for a transfer that is in a block since the first one.
// Shown as an error, it makes people send the money again; and "duplicate"
// taken for a success would be wrong too, because a node also says it of a
// transaction that only waits there and may never get into a block. So the
// blocks are asked.
//
// This file imports nothing: worker/test/sent-transaction.test.js runs it as
// it is.

/** The node refuses a transaction because it has it already. */
export const saysDuplicate = (message) =>
    /duplicate transaction|transaction is a duplicate/i.test(message || "");

/** The node refuses it because its time is over, or its reference block is another one there. */
export const saysTooLate = (message) => /expiration|tapos/i.test(message || "");

const seconds = (time) => Date.parse(time + "Z") / 1000;

/**
 * Look for the transaction in every block that can hold it: from the one after
 * the block it refers to, until it is expired. As long as a coming block may
 * still take it, this waits for that block.
 *
 * @param {(method: string, params: Array) => Promise<any>} ask  condenser_api
 * @param {{ ref_block_num: number, expiration: string }} transaction
 * @param {string} id  the transaction's id
 * @param {{ pause?: number, patience?: number }} [options]  milliseconds between
 *   two looks, and how many looks in a row may find no new block
 * @returns {Promise<object|null|undefined>} what the node answers for a
 *   transaction in a block; null when it is in none and can't get into one any
 *   more; undefined when that can't be told, because the node makes no blocks
 *   or doesn't give them
 */
export const findInBlocks = async (ask, transaction, id, { pause = 3000, patience = 7 } = {}) => {
    const end = seconds(transaction.expiration);
    let first = 0;
    let next = 0;
    let idle = 0;
    let again = false;
    try {
        for (;;) {
            const { head_block_number: head } = await ask("get_dynamic_global_properties", []);
            // The transaction names its block by the last 16 bits of the
            // number; this node may be some blocks before or after that one.
            if (!first) next = first = head - ((head - transaction.ref_block_num) << 16 >> 16) + 1;
            while (next <= head) {
                const block = await ask("get_block", [next]);
                const trx_num = block.transaction_ids.indexOf(id);
                if (trx_num >= 0) return { id, block_num: next, trx_num, expired: false };
                idle = 0;
                if (seconds(block.timestamp) < end) {
                    next++;
                } else if (!again) {
                    // The last block that can hold it. A block that was read
                    // as the newest may have been replaced by another since:
                    // once more, before "failed" is said.
                    again = true;
                    next = first;
                } else {
                    return null;
                }
            }
            if (idle++ >= patience) return undefined;
            await new Promise((resolve) => setTimeout(resolve, pause));
        }
    } catch (e) {
        return undefined;
    }
};
