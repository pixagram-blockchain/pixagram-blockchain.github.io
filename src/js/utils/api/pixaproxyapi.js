/**
 * Pixa Blockchain Proxy API System
 * Complete API wrapper with organized method groups.
 *
 * v4.4.0: All query/object caching removed. Every API call hits the network
 * and returns freshly-sanitized data. Only durable, non-derived data is
 * persisted to LacertaDB (settingsDb): user sessions, preferences, account
 * registry, notification-read receipts, Argon2id auto-tune benchmark, and
 * the offline broadcast outbox. The pixa_cache database is no longer opened.
 *
 * v4.5.0: Broadcasts are inclusion-confirmed. dpixa's BroadcastAPI.send()
 * — the funnel every broadcast.* convenience method and sendOperations()
 * go through — called condenser_api.broadcast_transaction, which answers
 * `{}` as soon as the node has the tx in its mempool. The proxy now routes
 * that funnel through condenser_api.broadcast_transaction_synchronous
 * (see PixaProxyAPI#_installSynchronousSend): the node holds the request
 * until it has applied a block containing the tx and answers
 * { id, block_num, trx_num, rc_cost }, or answers { expired: true } once a
 * block past the tx's expiration arrives (~60 s), which the proxy turns
 * into PixaAPIError('TX_EXPIRED'). Consequences: `vote_done` and every
 * other post-broadcast event fire after inclusion, never on a mempool
 * accept; the offline queue's `completed` status is truthful; and a tx a
 * node accepts but the block producers never include surfaces as an error
 * instead of vanishing. New `vote_pending` event carries the optimistic UI
 * in the meantime. Hivemind still indexes a block a second or two after
 * hived applies it, so read-backs go through VotesAPI#awaitVoteVisible or
 * TransactionStatusAPI#awaitHivemindBlock instead of trusting one read.
 *
 * NODE-SIDE PREREQUISITE: the API node's reverse proxy must keep a request
 * open longer than the worst-case synchronous wait (tx expiration 60 s +
 * one block). pixagram-node's jussi/nginx.conf ships proxy_read_timeout
 * 30s — raise it to 90s. Otherwise the expiry path comes back as HTTP 504,
 * dpixa's retryingFetch re-posts the same signed tx, and hived answers
 * "Transaction is a duplicate" while erasing the first request's callback.
 *
 * v4.5.1: Community edits are read back before they are reported as done.
 * A `community` custom_json (updateProps, setRole, subscribe, …) is not
 * interpreted by hived at all — hivemind parses it when IT processes the
 * block, so bridge.get_community lags the synchronous broadcast by the same
 * second or two as votes do. Two additions close that gap:
 *   - CommunitiesAPI#awaitPropsVisible(name, props, options?) polls
 *     bridge.get_community until the raw row carries the props that were
 *     broadcast (the community-side twin of VotesAPI#awaitVoteVisible), and
 *     awaitRoleVisible(name, account, role, options?) does the same for the
 *     roster — the condition a freshly created portal's first updateProps
 *     depends on, which CreateCommunityDialog used to approximate with a
 *     fixed 3 s sleep;
 *   - BroadcastAPI#customJson emits `community_updated` after every
 *     `community` custom_json is included, carrying the outgoing op so
 *     listeners can update optimistically while the read-back runs.
 *
 * v4.5.2: The other half of "sometimes it works". hived includes any
 * well-formed custom_json; it is hivemind that validates an updateProps
 * payload (CommunityOp._read_props), with asserts that discard the WHOLE
 * op on the first failure and leave only an `error` notification behind:
 * strings must be pre-stripped (a trailing space or newline = 'invalid
 * padding'), title 3–20 chars, about ≤ 120, description/flag_text ≤ 1000,
 * lang in ISO 639-1, no unknown keys. Whether an edit "takes" therefore
 * depends on its content. CommunitiesAPI#normalizeProps mirrors those rules
 * client-side (COMMUNITY_PROPS_RULES — one place to adjust if pixamind
 * differs), getLastPropsRejection reads the indexer's reason back, and the
 * read-back budget now reflects hivemind's trail_blocks lag (20 s default,
 * one shared deadline for the head-block gate and the content polling).
 *
 * v4.6.0 (key-material lifecycle, with session-manager v6.3 / yolo-buffer
 * v2.2 / pq-secure-vault v3.1):
 *   - logout()/disconnect()/Session.ENDED/Session.EXPIRED/PIN.LOCKED now lock
 *     KeyManager. Its encrypted cache used to outlive all of them, so
 *     requestKey()/getKeyIfAvailable()/getWalletKeys() kept answering for a
 *     logged-out or PIN-locked account.
 *   - KeyManager defers PIN validity to SessionManager (one clock, wall-clock
 *     based) and reads the current account's keys from it first.
 *   - Every BroadcastAPI call site resolves its key through
 *     requestKeyBuffer() (YOLOBuffer) and signs via
 *     PixaProxyAPI#_withPrivateKey / #_broadcastOperations, which zero the
 *     derived PrivateKey (`.secret`) without optional chaining. Opt-in
 *     config.SIGN_THEN_SEND signs inside the key scope and sends afterwards.
 *   - getWalletKeys(): requestPrivate now defaults to FALSE (BREAKING); a
 *     PIN-protected session needs `{ pin }` for a private export.
 *   - A DEVICE_UNWRAP_FAILED unlock is reported as VAULT_ERROR and not
 *     counted as a failed PIN attempt.
 *   - Dead LacertaDB-vault code removed from KeyManager (migrateKeysToVault,
 *     setVault → no-ops; unlockVault delegates to unlockWithPin); plaintext
 *     cache entries are refused rather than served.
 *
 * v4.7.0: TranslationAPI (`api.translation`). translateContent() sends the RAW
 * on-chain markdown (getContent(..., { raw: true })) to the translation Worker
 * and runs the translated markdown through the SAME SanitizationPipeline as
 * getContent() — it is untrusted text exactly like a chain body. Components
 * apply their usual render + boundary guard on top, so a translated body is
 * sanitized as many times as the original, never fewer. Endpoint:
 * CONFIG.TRANSLATE_ENDPOINT / initialize({ translateEndpoint }). The Worker
 * client (./pixa-translate.js) is loaded on first use.
 *
 * v4.7.1: Dead-node detection. `client.call` is wrapped at initialize()
 * (_installNodeWatch): three consecutive transport failures — no answer at
 * all, as opposed to a JSON-RPC error, which proves the node is alive — emit
 * `node_unreachable` { url, reason } once per client. pages/Index.js fails
 * over to the fastest working DEFAULT_NODES entry in memory (the saved
 * endpoint is untouched; the Settings dialog shows the fallback and offers
 * to keep it or retry). No event while navigator.onLine is false: that is the
 * offline queue's case, not a node switch.
 *
 * v4.7.2: Recurring transfers are cancelled with a ZERO AMOUNT, not zero
 * executions. The chain's recurrent_transfer validation rejects executions 0
 * ("Executions must be at least 1"; upstream Hive requires 2) before the
 * schedule is even looked up, so the wallet's cancel button — which re-sent
 * the schedule with executions: 0, as this file used to document — could
 * never succeed. With amount 0 the evaluator deletes the (from, to) schedule
 * and ignores recurrence/executions, which only have to pass validation:
 * BroadcastAPI#cancelRecurrentTransfer(from, to) sends amount 0 with values
 * that always do (RECURRENT_TRANSFER_CANCEL). recurrentTransfer() routes
 * executions 0 (or a zero amount) there, so callers that followed the old
 * contract now cancel instead of failing.
 *
 * v4.8.0: Multi-account sessions (session-manager v7) and a 7-day login.
 *   - Several accounts can be logged in at once; one is active. New:
 *     listAccounts(), switchAccount(account), getSessionInfo(). A login for
 *     another account ADDS it (the active one is parked, not orphaned).
 *     logout() logs out the active account and switches to the most recently
 *     used remaining one; logout({ account }) logs out a parked account,
 *     logout({ all: true }) everyone; with nobody logged in it does nothing.
 *     Events: `account_switched`, `accounts_changed`, `session_refreshed`,
 *     `session_deactivated` (session-manager AccountEvents).
 *   - CONFIG.SESSION_TIMEOUT 30 min → 7 days, CONFIG.MIN_SESSION_TIMEOUT
 *     3 days (floor applied by SessionManager); the window slides on user
 *     presence under the 30-day absolute cap.
 *   - When the active account leaves — logout, expiry, a logout in another
 *     tab, the PIN wipe — the most recently used other logged-in account
 *     takes over. SessionManager decides it inside its operation queue and
 *     announces `session_ended` { reason, next, switching } then
 *     `account_switched` { reason, replaces }; with nobody left,
 *     `session_ended` { reason } reaches the UI (it never listened to
 *     `session_expired`). Decided here, outside that queue, a switch landing
 *     in between made logout() end the wrong account.
 *   - A logged-out account's PIN hint (`vault_hint:<account>`, and the
 *     single `vault_hint` record when it is theirs) is deleted.
 *   - Cross-account safety: unlockWithPin({ account }) refuses an account
 *     that is not the active one (it used to unlock the ACTIVE account and
 *     cache its keys under the other name — reachable from KeyManager's
 *     pin_required path); KeyManager only raises a PIN prompt for the active
 *     account and holds the active account's keys only.
 *   - PIN lockout and the PIN_WIPE_LIMIT wipe are per account: the wipe used
 *     to clear EVERY stored session, and did not touch the in-memory
 *     session, so the right PIN still unlocked until the next reload. The
 *     counters are read from IndexedDB, not LacertaDB's per-tab document
 *     cache (each open tab counted on its own, multiplying the attempts
 *     before a lockout or the wipe), and a new login of the account starts
 *     them afresh (a lockout is kept in memory only when it could not be
 *     written: a copy there outlived that reset in the other tabs).
 *   - unlockWithPin() pins the account it means: a switch queued first no
 *     longer gets the PIN tried on (and counted against) the wrong account.
 *     A wrong PIN reports `attemptsRemaining` (before the next lockout or
 *     the wipe, whichever comes first) and `wipeNext` (that limit is the
 *     wipe); the wrong PIN that starts a lockout returns PIN_LOCKED
 *     { remainingSec } (it said AUTH_FAILED).
 *   - unlockWithPin() on a session that has no PIN (tab-only, or the PIN
 *     was removed in another tab) succeeds when the keys are there, and
 *     counts nothing.
 *   - restoreSession() and the KeyManager key sync re-check the active
 *     account after their awaits: a logout in another tab during a reload
 *     left the logged-out account's keys in KeyManager and announced it
 *     (session_restored) after the account that took over.
 *   - logout() emitted Session.ENDED twice, unlockWithPin() PIN.UNLOCKED
 *     twice (SessionManager already emits both).
 *   - quickLogin(): when the persistent session cannot be written, the login
 *     continues as a tab-only session instead of reporting success with no
 *     session behind it.
 *   - requiresUnlock() asks SessionManager first (it reported 'key' for an
 *     active persistent account whose keys KeyManager had not synced yet).
 *   - Offline queue (broadcast-queue v2.1): a queued operation records its
 *     signer and goes out only while that account is the active one — after
 *     a switch, login, resume or unlock to it, or when the page becomes
 *     visible; a drain never asks for a parked account's key (it signed with
 *     the active account's key, or prompted for the other's from the
 *     background), nor for any key in a hidden tab; a logout drops the
 *     account's queued operations.
 *   - logout() also resolves `wasActive` (Session.ENDED followed).
 *
 * v4.8.1: Keys from a master password, and a key entered again.
 *   - A master-password login caches only the roles whose derived key is
 *     still the account's (validateCredentials' matchedTypes, which every
 *     login passed and addAccountWithMasterKey ignored). A role whose key
 *     was changed on chain is asked for when needed, instead of signed with
 *     a key the chain rejects.
 *   - quickLogin() with a role key: the key given replaces the session's key
 *     of that role (the session's old key used to win), and only the stored
 *     session's keys are carried into the new session — not keys added to
 *     the tab's memory alone (UnlockKeyDialog).
 *
 * v4.9.0: Reward beneficiary. Every post (blog and artwork) and every
 * comment created through this API pays @rex a share of its author rewards
 * (REWARD_BENEFICIARY, utils/constants.js: account and weight).
 *   - PixaProxyAPI#_broadcastOperations — where comment(), _send() (so
 *     sendOperations() and commentOptions()) and the offline queue's drain
 *     all meet — follows each `comment` that creates a comment with a
 *     `comment_options` carrying the beneficiary, in the same transaction:
 *     the chain takes beneficiaries once, before the first vote, so that is
 *     the only moment they can be set. The rest of that comment_options is
 *     what a new comment has anyway (max payout 1 000 000.000 PXS,
 *     percent_pxs 10000, votes and curation allowed): nothing else about the
 *     payout changes.
 *   - Creates or edits: read from hived itself
 *     (database_api.get_comment_pending_payouts — an entry for every comment
 *     that exists, paid out or not; the indexer behind get_content trails it
 *     by a block or two and is only asked when database_api is not served).
 *     An edit — updateComment(), or comment() on a permlink that exists —
 *     goes out as before.
 *   - A comment_options of the caller's that sets beneficiaries gets @rex's
 *     share merged in (a larger one is kept), sorted by account as the chain
 *     requires; a new comment's own comment_options gets it instead of a
 *     second one.
 *   - A comment queued offline gets it when it is sent, checked against the
 *     chain then (the queue keeps the operations as the caller built them).
 *   - commentOptions() sent `percent_hbd`. dpixa (every published version)
 *     serializes `percent_pxs`, and the node reads `percent_pxs` too (checked
 *     with condenser_api.get_transaction_hex): dpixa signed 0 for the missing
 *     field while the node read its default 10000, so the signature never
 *     matched and every call failed. It sends `percent_pxs` now.
 *
 * v4.9.1: Comments carry their beneficiaries. SanitizationPipeline#
 * sanitizeComment dropped `beneficiaries` (and `max_accepted_payout`,
 * `percent_pxs`), which sanitizePost has always kept: a comment's payout
 * breakdown (PayoutSankey) showed its author at 100 % although every comment
 * published from the app pays REWARD_BENEFICIARY, and other front ends'
 * comments theirs. The comment entity now has the same payout fields as a
 * post's, through the same validators.
 *
 * v4.10.0: Reblogs and promoted posts, for the card menu.
 *   - BroadcastAPI#reblog(account, author, permlink, { undo }) and
 *     #unreblog(): the indexer's `delete: "delete"` form takes a reblog
 *     back. Both refuse the account's own post (undoing one would take the
 *     post off its author's blog). `reblog_done` { account, author,
 *     permlink, undo, result, blockNum } follows inclusion.
 *   - BroadcastAPI#promote(from, author, permlink, amount): PXS burned for
 *     a post — a transfer to `null` with the memo `@author/permlink`, the
 *     amount and the memo checked first since nothing is refunded.
 *     `post_promoted` { from, author, permlink, amount, result, blockNum }
 *     follows inclusion. Reading: every post entity already carried
 *     `promoted`, and communities.getRankedPosts({ sort: 'promoted' }) is
 *     the promoted feed.
 *   - SanitizationPipeline#sanitizePost keeps `reblogged_by` (sanitized
 *     account names): a feed entry names the followed accounts that
 *     reblogged it. It was dropped, so nothing could tell a reblog apart.
 *   - CommunitiesAPI#getRankedPosts({ …, strict: true }) throws when the
 *     listing could not be read, where it otherwise answers [] — for the
 *     pages that say a Promoted listing is empty.
 *
 * v4.10.1: The promotion memo is the post's address, with the category it
 * was posted in: "/pixelart/@alice/cat", not "@alice/cat".
 *   - BroadcastAPI#promote(from, author, permlink, amount, { category })
 *     writes "/category/@author/permlink" (a post's `url`) where the node's
 *     indexer counts that memo, and "@author/permlink" where it does not:
 *     Pixamind counted only the short memo up to 1.0.0, and the PXS of a
 *     memo it does not read is burned without promoting anything.
 *     `post_promoted` now carries `memo`.
 *   - BroadcastAPI#promotionMemo(author, permlink, { category }) answers the
 *     memo promote() would write, for the dialog that shows it first.
 *   - CommunitiesAPI#getPromotionMemos() reads the memos the node counts
 *     (features.promotion_memos of pixamind_api.get_info).
 *
 * v4.11.0: NFTs (chain hardfork 31, @pixagram/dpixa 1.7.0).
 *   - NftAPI (`api.nft`): what the chain holds at head block (getStatus,
 *     getParams, getChainState, isMinted — database_api) and what a page
 *     shows (getNft, listEditions, getHistory, getLicense — the indexer's
 *     pixamind_nft), every row validated field by field; and the actions,
 *     each one `nft` operation signed with the active key: mint (which can
 *     offer every edition in the same transaction), list, unlist, buy,
 *     transfer, burn. `nft_minted`, `nft_listed`, `nft_unlisted`, `nft_sold`,
 *     `nft_transferred` and `nft_burned` follow inclusion.
 *   - BroadcastAPI#nft(account, actions) is the funnel under them: one or
 *     more actions of one account in one transaction, written `[tag,
 *     payload]` with `extensions: []` — the form condenser_api reads and
 *     dpixa signs. `nft` is an active-key operation (ACTIVE_OPS) and is never
 *     queued offline.
 *   - SanitizationPipeline#sanitizePost keeps `nft_minted`, which every post
 *     the indexer returns carries since hardfork 31: the cards' "Is a NFT"
 *     pill, the menu's "Mint NFTs" and the NFTs tab of PostDialog read it.
 *     A minted post can no longer be edited or deleted: the chain refuses
 *     both, so the UI stops offering them.
 *
 * v4.12.0: The NFTs of an account, for the wallet's NFTs tab.
 *   - NftAPI#listOwned(account) and #listCreated(account): what an account
 *     holds and what it minted, newest first, page by page (pixamind_nft).
 *   - NftAPI#describe(posts): what a card needs of minted posts — title,
 *     category, NSFW label, the artwork's size, and the NFT with its market
 *     summary — in one read per 100 posts
 *     (pixamind_content.get_content_metadata).
 *   - NftAPI#getAccountHistory(account): every NFT event the account took part
 *     in, newest first — who sold or gave it which edition.
 *
 * v4.13.0: The edit history of a post or a comment.
 *   - ContentAPI#getPostHistory(author, permlink, { start, limit, bodies }):
 *     every version the indexer recorded, oldest first — the creation, then
 *     each edit, with its block, its time and the fields it changed
 *     (pixamind_content.get_post_history, @pixagram/dpixa 1.8.0). A title
 *     and a json_metadata come through the sanitizer as a post's own do. A
 *     body is the text its author sent, so that two versions can be compared
 *     character for character: show it as text, never as markup. Throws
 *     NOT_SUPPORTED on a node that serves no history, NOT_FOUND for a post
 *     that does not exist (any more).
 *   - Post and comment entities read `updated` where a row carries no
 *     `last_update`. The indexer's own listings (bridge: the ranked feeds, a
 *     discussion) name the time of the last edit that way; their entities
 *     said 0, and nothing could tell an edited post from one that never was.
 *
 * v4.14.0: A message signed as a logged-in account.
 *   - AuthAPI#signMessageAs(account, message, keyType = 'posting'): the
 *     signature of sha256(message) with the account's key, resolved through
 *     KeyManager like a broadcast's (a locked session asks for its PIN) and
 *     zeroed the same way. For a service of the site that needs proof the
 *     account agrees and has the chain node check it
 *     (database_api.verify_signatures): the push notifications are the first
 *     (utils/push.js). The message is text the service defines; it is never a
 *     transaction, which is signed over the chain id.
 *
 * v4.15.0: The chain's PXA/PXS market, for the wallet's convert dialog.
 *   - MarketAPI#getRecentTrades(limit): the last trades, newest first.
 *   - BroadcastAPI#limitOrderCreate checks both amounts before it asks for the
 *     key, like the other operations that move money. Its default expiration,
 *     and limitOrderCreate2's, is 27 days (LIMIT_ORDER_LIFETIME_MS): the 28 it
 *     used are the chain's maximum counted from the head block, whose time is
 *     behind the browser's, so an order without its own date was refused.
 *
 * v4.16.0: A private key is overwritten as soon as it has served.
 *   - privateKeyFromWif() makes every PrivateKey that comes from a WIF, out of
 *     its bytes and without the copies PrivateKey.fromString leaves behind,
 *     and zeroPrivateKey() overwrites the bytes dpixa itself holds
 *     (private-key.js). From the session to the signature, a broadcast's key
 *     is a string nowhere.
 *   - AuthAPI#generateKeys and #suggestMasterPassword overwrite what they
 *     derive, too.
 *
 * @version 4.16.0
 *
 * API Groups and Methods:
 *
 * PixaProxyAPI (Main Class):
 *   - initialize(config)
 *   - restoreSession()
 *   - logout(options)                 // { account?, all?, switchToNext? }
 *   - listAccounts()                  // every logged-in account + expiry
 *   - switchAccount(account)
 *   - getSessionInfo()                // active account, sync, + expiry
 *   - initializeVault(pin, options)
 *   - isVaultInitialized()
 *   - unlockWithPin(pin, options)
 *   - isPinEnabled()
 *   - requiresUnlock(keyType)
 *   - validateCredentials(account, key, keyType)
 *   - quickLogin(account, key, keyType, options)
 *   - disconnect()
 *   - updateConfig(newConfig)
 *   - formatAccount(account)
 *   - processPost(post, renderOptions)
 *   - processComment(comment, renderOptions)
 *   - processMemo(memo)
 *   - extractPlainText(body)
 *   - summarizeContent(body, sentenceCount)
 *   - sanitizeUsername(rawUsername)
 *   - hasVaultConfig()
 *   - getWalletKeys(account, options)
 *
 * database (DatabaseAPI):
 *   - call(method, params)
 *   - getDatabaseInfo()
 *   — find_* family (AppBase database_api.find_*) —
 *   - findAccounts(accounts, delayedVotesActive)
 *   - findComments(commentsTuples)
 *   - findVotes(author, permlink)
 *   - findChangeRecoveryAccountRequests(accounts)
 *   - findCollateralizedConversionRequests(account)
 *   - findDeclineVotingRightsRequests(accounts)
 *   - findEscrows(from)
 *   - findHbdConversionRequests(account)
 *   - findLimitOrders(account)
 *   - findOwnerHistories(owner)
 *   - findSavingsWithdrawals(account)
 *   - findVestingDelegationExpirations(account)
 *   - findVestingDelegations(account)
 *   - findWithdrawVestingRoutes(account, order)
 *   — list_* family (AppBase database_api.list_*) —
 *   - listAccounts({start, limit, order})
 *   - listChangeRecoveryAccountRequests({start, limit, order})
 *   - listComments({start, limit, order})
 *   - listDeclineVotingRightsRequests({start, limit, order})
 *   - listEscrows({start, limit, order})
 *   - listHbdConversionRequests({start, limit, order})
 *   - listLimitOrders({start, limit, order})
 *   - listOwnerHistories({start, limit})
 *   - listSavingsWithdrawals({start, limit, order})
 *   - listVestingDelegationExpirations({start, limit, order})
 *   - listVestingDelegations({start, limit, order})
 *   - listVotes({start, limit, order})
 *   - listWithdrawVestingRoutes({start, limit, order})
 *   — misc —
 *   - getRewardFunds()
 *   - getHardforkProperties()
 *
 * tags (TagsAPI):
 *   - getTrendingTags(afterTag, limit)
 *   - getDiscussionsByTrending(query)
 *   - getDiscussionsByCreated(query)
 *   - getDiscussionsByHot(query)
 *   - getDiscussionsByPromoted(query)
 *   - getDiscussionsByPayout(query)
 *   - getDiscussionsByVotes(query)
 *   - getDiscussionsByActive(query)
 *   - getDiscussionsByChildren(query)
 *   - getDiscussionsByMuted(query)
 *
 * blocks (BlocksAPI):
 *   - getBlock(blockNum)
 *   - getBlockHeader(blockNum)
 *   - getOpsInBlock(blockNum, onlyVirtual)
 *   - getBlockRange(startingBlockNum, count)
 *   - enumVirtualOps(params)
 *
 * globals (GlobalsAPI):
 *   - getDynamicGlobalProperties()
 *   - getChainProperties()
 *   - getFeedHistory()
 *   - getCurrentMedianHistoryPrice()
 *   - getHardforkVersion()
 *   - getRewardFund(name)
 *   - getVestingDelegations(account, from, limit)
 *   - getConfig()
 *   - getVersion()
 *   - getExpiringVestingDelegations(account, afterDate, limit)
 *   - getConversionRequests(account)
 *   - getCollateralizedConversionRequests(account)
 *
 * prices (PricesAPI):
 *   - get({forceRefresh})
 *   - getSync()
 *   - setExchangeEnabled(on)
 *   - getPXAUSDPrice({forceRefresh})
 *   - pxaToUsd(pxa) / pxsToUsd(pxs) / payoutToUsd(payout)
 *   - getFiatRate(quote, base) / getFiatRates(quotes, base)
 *   - usdToFiat(usd, currency, base) / pxsToFiat(pxs, currency) / pxaToFiat(pxa, currency)
 *
 * accounts (AccountsAPI):
 *   - getAccounts(accounts, forceRefresh)
 *   - lookupAccounts(lowerBound, limit)
 *   - lookupAccountNames(accounts)
 *   - getAccountCount()
 *   - getAccountHistory(account, from, limit, operationBitmask)
 *   - getAccountHistoryFull({account, start, limit, includeReversible, operationFilterLow, operationFilterHigh})
 *   - getAccountReputations(lowerBound, limit)
 *   - getAccountNotifications(account, limit)
 *   - getReadNotificationIds(account)
 *   - markNotificationsRead(account, notificationIds)
 *   - clearReadNotifications(account)
 *   - getEscrow(from, escrowId)
 *   - findRecurrentTransfers(account)
 *   - findProposals(ids, order, orderDirection, status, limit)
 *   - listProposals(start, limit, order, orderDirection, status)
 *   - listProposalVotes(start, limit, order, orderDirection, status)
 *
 * market (MarketAPI):
 *   - getOrderBook(limit)
 *   - getOpenOrders(account)
 *   - getTicker()
 *   - getTradeHistory(start, end, limit)
 *   - getRecentTrades(limit)
 *   - getMarketHistory(bucketSeconds, start, end)
 *   - getMarketHistoryBuckets()
 *   - getVolume()
 *
 * authority (AuthorityAPI):
 *   - getOwnerHistory(account)
 *   - getRecoveryRequest(account)
 *   - getWithdrawRoutes(account, type)
 *   - getAccountBandwidth(account, type)
 *   - getSavingsWithdrawFrom(account)
 *   - getSavingsWithdrawTo(account)
 *   - verifyAuthority(stx)
 *
 * votes (VotesAPI):
 *   - getActiveVotes(author, permlink)
 *   - getAccountVotes(account)
 *   - awaitVoteVisible(voter, author, permlink, weight, options?)  // poll hivemind until the vote row matches
 *
 * content (ContentAPI):
 *   - getContent(author, permlink, options?)   // options.raw=true → bypass cache + sanitization
 *   - getPostHistory(author, permlink, { start?, limit?, bodies? })  // every recorded version, oldest first
 *   - getContentReplies(author, permlink)
 *   - getDiscussionsByAuthorBeforeDate(author, startPermlink, beforeDate, limit)
 *   - getRepliesByLastUpdate(author, startPermlink, limit)
 *   - getDiscussionsByComments(query)
 *   - getDiscussionsByBlog(query)
 *   - getDiscussionsByFeed(query)
 *   - getAccountPosts(account, sort, limit, options)
 *   - getState(path)
 *
 * witnesses (WitnessesAPI):
 *   - getWitnessByAccount(account)
 *   - getWitnessesByVote(from, limit)
 *   - lookupWitnessAccounts(lowerBound, limit)
 *   - getWitnessCount()
 *   - getActiveWitnesses()
 *   - getWitnessSchedule()
 *
 * follow (FollowAPI):
 *   - getFollowers(account, startFollower, type, limit)
 *   - getFollowing(account, startFollowing, type, limit)
 *   - getFollowCount(account)
 *   - getFeedEntries(account, startEntryId, limit)
 *   - getBlogEntries(account, startEntryId, limit)
 *   - getRebloggedBy(author, permlink)
 *   - getBlogAuthors(account)
 *   - getSubscriptions(account)
 *
 * broadcast (BroadcastAPI):
 *   - updateAccount2(params) — params.externalKey bypasses keyManager
 *   - updateProfile(account, profileObject, externalKey?)
 *   - vote(voter, author, permlink, weight)
 *   - comment(params)                  // a new post/comment pays REWARD_BENEFICIARY (@rex)
 *   - commentOptions(params)           // beneficiaries set here include @rex's share
 *   - transfer(from, to, amount, memo)
 *   - promote(from, author, permlink, amount, options?)   // burns PXS for a post: transfer to `null`; options.category: the memo is the post's address, /category/@author/permlink
 *   - promotionMemo(author, permlink, options?)   // the memo promote() would write now: the address, or @author/permlink where the node counts only that
 *   - transferToVesting(from, to, amount)
 *   - withdrawVesting(account, vestingShares)
 *   - delegateVestingShares(delegator, delegatee, vestingShares)
 *   - transferToSavings(from, to, amount, memo)
 *   - transferFromSavings(from, requestId, to, amount, memo)
 *   - cancelTransferFromSavings(from, requestId)
 *   - claimRewardBalance(account)
 *   - recurrentTransfer(params)               // executions 0 / amount 0 → cancelRecurrentTransfer
 *   - cancelRecurrentTransfer(from, to, symbol?) // amount-0 recurrent_transfer (executions 0 is rejected by the chain)
 *   - follow(follower, following)
 *   - unfollow(follower, following)
 *   - mute(follower, following)
 *   - reblog(account, author, permlink, options?)   // options.undo takes it back; never the account's own post
 *   - unreblog(account, author, permlink)
 *   - customJson(params)
 *   - nft(account, actions)            // one or more nft actions ([tag|name, payload]) in one transaction; active key
 *   - deleteComment(author, permlink)
 *   - updateComment(params)            // edit post/comment in place (HIVE-style body patching)
 *   - accountCreate(params)
 *   - accountCreateWithDelegation(params)
 *   - accountWitnessVote(account, witness, approve)
 *   - accountWitnessProxy(account, proxy)
 *   - witnessUpdate(params)
 *   - setWithdrawVestingRoute(fromAccount, toAccount, percent, autoVest)
 *   - limitOrderCreate(params)
 *   - limitOrderCancel(owner, orderId)
 *   - convertPixa(owner, amount, requestId)
 *   - sendOperations(operations, key)
 *   - accountUpdate(params)
 *   - claimAccount(creator, fee)
 *   - createClaimedAccount(params)
 *   - collateralizedConvert(owner, amount, requestId)
 *   - limitOrderCreate2(params)
 *   - feedPublish(publisher, exchangeRate)
 *   - witnessSetProperties(owner, props)
 *   - escrowTransfer(params)
 *   - escrowApprove(params)
 *   - escrowDispute(params)
 *   - escrowRelease(params)
 *   - createProposal(params)
 *   - updateProposal(params)
 *   - updateProposalVotes(voter, proposalIds, approve)
 *   - removeProposal(proposalOwner, proposalIds)
 *   - requestAccountRecovery(recoveryAccount, accountToRecover, newOwnerAuthority)
 *   - recoverAccount(accountToRecover, newOwnerAuthority, recentOwnerAuthority)
 *   - changeRecoveryAccount(accountToRecover, newRecoveryAccount)
 *   - declineVotingRights(account, decline)
 *   — raw passthroughs (pre-signed transactions) —
 *   - broadcastTransaction(tx)
 *   - broadcastTransactionSynchronous(tx)
 *   - networkBroadcastTransaction(tx)
 *
 * auth (AuthAPI):
 *   - isWif(key)
 *   - toWif(username, password, role)
 *   - wifToPublic(wif)
 *   - signMessage(message, wif)
 *   - signMessageAs(account, message, keyType?)        // with a logged-in account's key
 *   - verifySignature(message, signature, publicKey)
 *
 * formatter (FormatterAPI):
 *   - reputation(rawReputation)
 *   - vestToPixa(vestingShares, totalVestingShares, totalVestingFundPixa)
 *   - pixaToVest(pixa, totalVestingShares, totalVestingFundPixa)
 *   - vestToSteem() [deprecated alias]
 *   - steemToVest() [deprecated alias]
 *   - formatAsset(amount, symbol, precision)
 *
 * blockchain (BlockchainAPI):
 *   - getBlockHeader(blockNum)
 *   - getBlock(blockNum)
 *   - getTransaction(txId)
 *   - getTransactionHex(tx)
 *   - getCurrentBlockNum(mode)
 *   - getCurrentBlockHeader(mode)
 *   - getCurrentBlock(mode)
 *   - getBlockNumbers(options) [AsyncGenerator]
 *   - getBlocks(options) [AsyncGenerator]
 *   - getOperations(options) [AsyncGenerator]
 *   - getBlockNumberStream()
 *   - getBlockStream()
 *   - getOperationsStream()
 *   - getPotentialSignatures(tx)
 *   - getRequiredSignatures(tx, availableKeys)
 *   - isKnownTransaction(trxId)
 *   - getTransactionFromHistory(trxId, includeReversible)
 *
 * rc (ResourceCreditsAPI):
 *   - getResourceParams()
 *   - getResourcePool()
 *   - findRcAccounts(accounts)
 *   - listRcAccounts({start, limit})
 *   - listRcDirectDelegations({start, limit})
 *   - getRCMana(account)
 *   - getVPMana(account)
 *   - getRcStats()
 *   - calculateRCMana(rcAccount)
 *   - calculateVPMana(account)
 *   - calculateRCCost(operationType, operationData)
 *
 * communities (CommunitiesAPI):
 *   - getCommunity(name, observer)
 *   - PROPS_RULES                                       // the indexer's updateProps limits (edit COMMUNITY_PROPS_RULES if the fork differs)
 *   - normalizeProps(props)                             // trim/coerce/drop-unknown + list what the indexer would still reject
 *   - awaitPropsVisible(name, props, options?)         // poll bridge.get_community until the broadcast props are indexed
 *   - awaitRoleVisible(name, account, role, options?)  // poll until the roster shows account holding role (community exists)
 *   - getLastPropsRejection(actor, options?)           // the indexer's `error` notification for a skipped community op
 *   - listCommunities(options)
 *   - getSubscriptions(account)
 *   - getRankedPosts(options)          // options.strict: throws where it otherwise answers [] for a failed read
 *   - getPromotionMemos()              // the promotion memos the node's indexer counts ([] when it does not say)
 *   - getAccountPosts(account, sort, options)
 *   - getDiscussion(author, permlink, observer)
 *   - getPost(author, permlink, observer)
 *   - getPostHeader(author, permlink)
 *   - getProfile(account, observer)
 *   - getCommunityContext(name, account)
 *   - getRelationshipBetweenAccounts(account1, account2)
 *   - getFollowList(account)
 *   - doesUserFollowAnyLists(account)
 *   - getPayoutStats(name)
 *   - listCommunityRoles(name, last, limit)
 *   - listSubscribers(name, last, limit)
 *   - listPopCommunities(limit)
 *   - setRole(community, account, role)
 *   - setUserTitle(community, account, title)
 *   - mutePost(community, account, permlink, notes)
 *   - unmutePost(community, account, permlink, notes)
 *   - updateCommunityProps(community, props)
 *   - subscribe(community)
 *   - unsubscribe(community)
 *   - pinPost(community, account, permlink)
 *   - unpinPost(community, account, permlink)
 *   - flagPost(community, account, permlink, notes)
 *
 * keys (AccountByKeyAPI):
 *   - getKeyReferences(keys)
 *
 * transaction (TransactionStatusAPI):
 *   - findTransaction(transactionId, expiration)
 *   - isConfirmed(transactionId)
 *   - getHivemindHead()                          // hive.db_head_state → { db_head_block, db_head_time, db_head_age } | null
 *   - awaitHivemindBlock(blockNum, options?)     // resolve once hivemind has indexed blockNum
 *
 * jsonrpc (JsonRpcAPI):
 *   - getMethods(forceRefresh)
 *   - getSignature(method)
 *   - hasMethod(method)
 *   - getNamespaces()
 *   - clearCache()
 *
 * rewards (RewardsAPI):
 *   - simulateCurvePayouts({variableReward, posts})
 *
 * nft (NftAPI):
 *   — the chain, at head block (database_api) —
 *   - getStatus()                                  // { supported, active, activatesAt, params }: hardfork 31 live or not
 *   - getParams()                                  // mint fee per edition and the limits in force
 *   - getChainState(author, permlink, edition?)    // { nft, edition }: what an action is checked against
 *   - isMinted(author, permlink)
 *   — the indexer (pixamind_nft) —
 *   - getNft(author, permlink)                     // terms + market summary; null when not minted
 *   - listEditions(author, permlink, { sort, owner, limit, start })
 *   - getHistory(author, permlink, { edition, limit, start })
 *   - getLicense(author, permlink)                 // the full license text + its SHA-256
 *   - listOwned(account, { limit, start })         // NFTs an account holds editions of: { nft, held, listed, acquired }
 *   - listCreated(account, { limit, start })       // NFTs an account minted, with their market summary; `total`
 *   - getAccountHistory(account, { limit, start }) // NFT events an account took part in, on either side; newest first
 *   - describe(posts)                              // [{ author, permlink, title, category, nsfw, width, height, nft } | null], 100 posts a read
 *   - awaitIndexed(blockNum, options?)             // resolve once the indexer has processed an action's block
 *   — actions (active key) —
 *   - mint({ account, permlink, editions, royalty, license, fee?, price? })
 *   - list({ account, author, permlink, edition, price, expiration? })      // edition 0: the reserve
 *   - unlist({ account, author, permlink, edition })
 *   - buy({ account, author, permlink, edition, price })
 *   - transfer({ account, author, permlink, edition, to })
 *   - burn({ account, author, permlink, edition })
 *
 * translation (TranslationAPI):
 *   - translateContent(author, permlink, { target, source?, signal?, onProgress?, onStatus? })
 *       // raw chain body → translation Worker → SanitizationPipeline (as getContent)
 *   - sameLanguage(a, b)                       // e.g. a post already in the reader's language
 *   - languages()                              // target languages offered by the Worker
 *   - setEndpoint(url)
 */

// Shared LacertaDB instance — constructed in utils/settings.js (main bundle,
// runs at script evaluation) with the exact turboSerial options this class
// used to pass itself. The app-settings layer and this API now hold ONE
// instance over ONE database ('user_settings'); app settings live in the
// quickStore namespace, which nothing here touches. See the constructor.
import { lacerta } from '../settings';
import JSLoader from '../JSLoader';
// v4.9.0: the reward beneficiary of every new post and comment. Lives with
// the app's other shared literals (utils/settings.js imports the same file).
import { REWARD_BENEFICIARY } from '../constants';
import { getRewardSnapshot, getRewardSnapshotSync, votingBars } from '../voteValue';
import EventEmitter from 'events';
import { CryptoUtils } from './crypto-utils.js';
import { PixaEvents }  from './events.js';
import { SessionManager, SessionMode, SessionExpiredError, SessionNotFoundError, PinRequiredError, AccountEvents } from './session-manager.js';
import { ConnectivityMonitor } from './connectivity-monitor.js';
import { BroadcastQueue, OfflineNotQueueableError, OfflineError } from './broadcast-queue.js';
import { YOLOBuffer } from './yolo-buffer.js';
import { secretOfWif, zeroPrivateKey } from './private-key.js';
import { createSlicer } from '../time-slice';

// ── Lazy-loaded: ../utils/sanitizer ──
let pixaContentInit = null;
let wasmSanitizePost = null;
let wasmSanitizeComment = null;
let wasmSetImageProxyBase = null;
let wasmSafeProfileImage = null;
let wasmInspectImageDataUri = null;
let wasmSanitizeMemo = null;
let wasmSafeJson = null;
let wasmSafeString = null;
let wasmExtractPlainText = null;
let wasmSummarizeContent = null;
let wasmSanitizeUsername = null;
let wasmSanitizeForInjection = null;

// A post's json_metadata.description may show one image, like a comment
// (the comment tier's max_comment_images). ContentSanitizer.renderDescription
// renders every other description — communities, sanitizeDescription() —
// image-free, as the tier always did before it admitted images.
const POST_DESCRIPTION_RENDER = Object.freeze({ max_comment_images: 1 });

// ── Lazy-loaded: @pixagram/dpixa ──
let Client = null;
let PrivateKey = null;
let PublicKey = null;
let Signature = null;
let cryptoUtils = null;
let Asset = null;
let Price = null;
let Memo = null;
let utils = null;
let Types = null;
let BlockchainMode = 1;
let getVestingSharePrice = null;
let getVests = null;
let VERSION = null;
let DEFAULT_CHAIN_ID = null;
let NETWORK_ID = 128;

/**
 * A dpixa PrivateKey from a WIF, without the copies of the secret that
 * PrivateKey.fromString leaves behind (see private-key.js). For the caller to
 * overwrite with zeroPrivateKey() once it has served.
 *
 * @param {Uint8Array|string} wif — its ASCII bytes, or a string where there is
 *        nothing better: that one stays in memory, like any string
 * @returns {object} dpixa PrivateKey
 * @throws {Error} when it is not a private key
 */
function privateKeyFromWif(wif) {
    const bytes = typeof wif === 'string' ? new TextEncoder().encode(wif) : wif;
    try {
        return PrivateKey.from(secretOfWif(bytes, cryptoUtils.doubleSha256));
    } finally {
        if (bytes !== wif) bytes.fill(0);
    }
}

// SecureVault loaded lazily — see _ensureVault()
let _SecureVault = null;
let _initSecureVault = null;

// Schema stamp — bump when collections or indexes change.
// On warm start the entire collection/index setup is skipped.
const SCHEMA_VERSION = 'pixa_schema_4.3.0';

// ============================================
// Configuration
// ============================================

const CONFIG = {
    ARGON2_MEMORY_KIB: 32768,
    ARGON2_ITERATIONS: 2,
    ARGON2_AUTOTUNE_TTL: 7 * 24 * 60 * 60 * 1000, // re-benchmark after 7 days
    ARGON2_AUTOTUNE_TARGET_MS: 2000,              // time one derivation may take
    // v4.8: a login lasts 7 days without activity (was 30 minutes — and the
    // window only slid on reload/unlock, so active users were logged out and
    // their stored keys deleted). The window now slides on user presence;
    // MAX_SESSION_LIFETIME below still caps it.
    SESSION_TIMEOUT: 7 * 24 * 60 * 60 * 1000,
    // v4.8: floor for any session, whatever a caller asks for (SessionManager
    // clamps; older rows are lifted on their next refresh).
    MIN_SESSION_TIMEOUT: 3 * 24 * 60 * 60 * 1000,
    PIN_TIMEOUT: 5 * 60 * 1000,
    // SECURITY (v4.3 — M1): Raised from 6 to 8. A 6-char PIN has at most
    // ~36 bits of entropy — brute-forcible with Argon2id in ~175 days on
    // consumer hardware. 8 chars raises the floor to ~41 bits (~12 years).
    MIN_PIN_LENGTH: 8,
    // SECURITY (v4.3 — M1): Minimum estimated entropy in bits. PINs that
    // pass the length check but are low-entropy (e.g. "12345678", "password")
    // are rejected. 0 = disabled (length check only).
    MIN_PIN_ENTROPY: 30,
    PIN_MAX_ATTEMPTS: 10,
    PIN_LOCKOUT_MS: 5 * 60 * 1000,
    PIN_WIPE_LIMIT: 50,
    // v4.6: sign inside the key scope, send afterwards (see
    // PixaProxyAPI#_broadcastOperations). Cuts the private key's lifetime
    // from the whole broadcast_transaction_synchronous wait (1.5–60 s) to
    // the signature itself. OFF until exercised against the fork on a test
    // account: it bypasses dpixa's convenience methods.
    SIGN_THEN_SEND: false,
    // SECURITY (v4.3 — M2): Absolute session lifetime. Even with sliding
    // window refresh, sessions expire after this duration from creation.
    // Prevents indefinite session survival on compromised devices.
    MAX_SESSION_LIFETIME: 30 * 24 * 60 * 60 * 1000, // 30 days
    DEFAULT_NODES: [
        'https://api.pixagram.com'
    ],
    APP_NAME: 'pixagram/4.2.0',
    PAGINATION_LIMIT: 20,
    // Translation Worker (Cloudflare, origin-locked to pixagram.com) in front
    // of the Hugging Face Space — see TranslationAPI. Override with
    // initialize({ translateEndpoint }); an empty value disables translation.
    TRANSLATE_ENDPOINT: 'https://pixagram-translate.p1x4.workers.dev',
    // Cloudflare Turnstile site key, needed only when the Worker runs with
    // REQUIRE_SESSION=true. Override with initialize({ translateTurnstileSiteKey }).
    TRANSLATE_TURNSTILE_SITE_KEY: '',
    // Testnet chain ID (HIVE-shared value). This used to be the library's
    // DEFAULT_CHAIN_ID in dpixa <= 1.3.x, so leaving CHAIN_ID null "just worked"
    // against testnet by coincidence — mainnet and testnet constants were
    // identical. Starting with dpixa 1.4.x the mainnet constant was flipped to
    // the ASCII-"pixagram"+zeros value for the live chain cutover, while the
    // testnet constant was kept at 18dcf0…4e. Pinning it here makes the proxy
    // independent of whatever `DEFAULT_CHAIN_ID` the installed dpixa exposes.
    CHAIN_ID: '706978616772616d000000000000000000000000000000000000000000000000',
    ADDRESS_PREFIX: 'PIX',

    // Asset symbol mapping: [blockchain_symbol, display_symbol]
    // Entry[0] = on-chain name (used in broadcast operations)
    // Entry[1] = display name  (used after sanitization / in the app)
    ASSET_LIQUID: ['PIXA', 'PIXA'],
    ASSET_SUPRA:  ['PXS',   'PXS'],
    ASSET_POWER:  ['VESTS', 'VESTS'],
};

// ============================================
// PIN Strength Estimation (M1)
// ============================================

/**
 * SECURITY (v4.3 — M1): Lightweight PIN entropy estimator.
 *
 * Estimates effective entropy in bits based on character class diversity,
 * pattern detection, and common weak PIN/password blacklist. This is NOT
 * a full zxcvbn — it's a fast heuristic that catches the worst offenders
 * without adding a 400KB dependency.
 *
 * @param {string} pin
 * @returns {{ bits: number, feedback: string|null, feedbackKey: string|null }}
 *          `feedback` is English (logs); `feedbackKey` is its translation key.
 */
// Common weak PINs/passwords blacklist — module-level Set so
// estimatePinEntropy doesn't re-allocate the list per call and the
// membership check is O(1).
const WEAK_PIN_SET = new Set([
    'password', 'passw0rd', '12345678', '123456789', '1234567890',
    'qwerty', 'qwertyui', 'abcdefgh', 'letmein', 'welcome',
    'trustno1', 'iloveyou', 'sunshine', 'princess', 'football',
    'dragon', 'master', 'monkey', 'shadow', 'michael',
    'mustang', 'access', 'superman', 'batman', 'charlie',
    '00000000', '11111111', '22222222', '88888888', '99999999',
    'abc123', 'admin', 'login', 'starwars', 'whatever',
]);

function estimatePinEntropy(pin) {
    if (!pin) return { bits: 0, feedback: 'PIN is empty', feedbackKey: 'components.pixaproxyapi.pin_is_empty' };

    const lower = pin.toLowerCase();
    if (WEAK_PIN_SET.has(lower)) {
        return { bits: 5, feedback: 'This is a commonly used password', feedbackKey: 'components.pixaproxyapi.commonly_used_password' };
    }

    // Character class analysis
    let hasLower = false, hasUpper = false, hasDigit = false, hasSpecial = false;
    for (const c of pin) {
        if (c >= 'a' && c <= 'z') hasLower = true;
        else if (c >= 'A' && c <= 'Z') hasUpper = true;
        else if (c >= '0' && c <= '9') hasDigit = true;
        else hasSpecial = true;
    }

    let poolSize = 0;
    if (hasLower) poolSize += 26;
    if (hasUpper) poolSize += 26;
    if (hasDigit) poolSize += 10;
    if (hasSpecial) poolSize += 32;

    // Base entropy: log2(poolSize) * length
    let bits = Math.log2(poolSize || 1) * pin.length;

    // Penalty: repeated characters (e.g. "aaaa1234")
    const charFreq = {};
    for (const c of pin) charFreq[c] = (charFreq[c] || 0) + 1;
    const maxRepeat = Math.max(...Object.values(charFreq));
    if (maxRepeat >= pin.length * 0.5) {
        bits *= 0.5;
    } else if (maxRepeat >= pin.length * 0.35) {
        bits *= 0.7;
    }

    // Penalty: sequential characters (e.g. "12345678", "abcdefgh")
    let seqCount = 0;
    for (let i = 1; i < pin.length; i++) {
        if (pin.charCodeAt(i) === pin.charCodeAt(i - 1) + 1 ||
            pin.charCodeAt(i) === pin.charCodeAt(i - 1) - 1) {
            seqCount++;
        }
    }
    if (seqCount >= pin.length * 0.6) {
        bits *= 0.4;
    } else if (seqCount >= pin.length * 0.4) {
        bits *= 0.65;
    }

    // Penalty: all same character class (pure digits, pure lowercase)
    const classCount = [hasLower, hasUpper, hasDigit, hasSpecial].filter(Boolean).length;
    if (classCount === 1 && pin.length <= 10) {
        bits *= 0.7;
    }

    bits = Math.round(bits * 10) / 10;

    let feedback = null;
    let feedbackKey = null;
    if (bits < 20) {
        feedback = 'PIN is very weak — add mixed character types and avoid patterns';
        feedbackKey = 'components.pixaproxyapi.pin_is_very_weak';
    } else if (bits < 30) {
        feedback = 'PIN is weak — use a longer passphrase with mixed characters';
        feedbackKey = 'components.pixaproxyapi.pin_is_weak';
    } else if (bits < 40) {
        feedback = 'PIN could be stronger — consider adding special characters';
        feedbackKey = 'components.pixaproxyapi.pin_could_be_stronger';
    }

    return { bits, feedback, feedbackKey };
}

// ============================================
// Asset Symbol Translation
// ============================================

// Build lookup maps from CONFIG asset definitions
// fromChain: blockchain_symbol → display_symbol  (used when sanitizing data FROM the chain)
// toChain:   display_symbol → blockchain_symbol   (used when preparing data FOR broadcast)
const ASSET_MAP_FROM_CHAIN = {};
const ASSET_MAP_TO_CHAIN = {};
const ASSET_PRECISION = {};

for (const def of [CONFIG.ASSET_LIQUID, CONFIG.ASSET_SUPRA, CONFIG.ASSET_POWER]) {
    const [chainSymbol, displaySymbol] = def;
    ASSET_MAP_FROM_CHAIN[chainSymbol] = displaySymbol;
    ASSET_MAP_TO_CHAIN[displaySymbol] = chainSymbol;
}

// Precision: the power asset uses 6 decimal places; liquid and supra use 3.
// Both the on-chain and the display symbol are registered for each asset so
// lookups succeed on either side of the translation.
ASSET_PRECISION[CONFIG.ASSET_POWER[0]]  = 6;
ASSET_PRECISION[CONFIG.ASSET_POWER[1]]  = 6;
ASSET_PRECISION[CONFIG.ASSET_LIQUID[0]] = 3;
ASSET_PRECISION[CONFIG.ASSET_LIQUID[1]] = 3;
ASSET_PRECISION[CONFIG.ASSET_SUPRA[0]]  = 3;
ASSET_PRECISION[CONFIG.ASSET_SUPRA[1]]  = 3;

// True when every symbol maps to itself, i.e. the translation layer is a no-op
// for this chain configuration. Computed once at module load.
const ASSET_TRANSLATION_IS_IDENTITY =
    Object.keys(ASSET_MAP_FROM_CHAIN).every(k => ASSET_MAP_FROM_CHAIN[k] === k) &&
    Object.keys(ASSET_MAP_TO_CHAIN).every(k => ASSET_MAP_TO_CHAIN[k] === k);

/**
 * Parse an asset string into its numeric amount and symbol.
 * @param {string} assetStr - e.g. "123.456 TESTS" or "0.000000 VESTS"
 * @returns {{ amount: number, symbol: string, raw: string } | null}
 */
function parseAsset(assetStr) {
    if (typeof assetStr !== 'string') return null;
    const parts = assetStr.trim().split(' ');
    if (parts.length !== 2) return null;
    const amount = parseFloat(parts[0]);
    if (isNaN(amount)) return null;
    return { amount, symbol: parts[1], raw: assetStr };
}

/**
 * Format a parsed asset back to a string with the correct precision.
 * @param {number} amount
 * @param {string} symbol
 * @returns {string}
 */
function formatAssetString(amount, symbol) {
    const precision = ASSET_PRECISION[symbol] ?? 3;
    return `${amount.toFixed(precision)} ${symbol}`;
}

/**
 * Re-precision a decimal digit string without going through a float.
 *
 * Pads with zeros when the fractional part is short, and rounds half-up using
 * string arithmetic when it is long. `toFixed()` cannot be used here: VESTS
 * carries 6 decimals and balances run to 9 integer digits, so a value like
 * 458123456.123456 sits at 15 significant digits — the edge of float64 — and
 * a parseFloat/toFixed round-trip can silently mutate its low digits.
 *
 * @param {string} numStr - e.g. "458123456.123456" or "-1.5"
 * @param {number} precision - required number of decimal places
 * @returns {string|null} re-precisioned digit string, or null if unparseable
 */
function reprecisionDecimalString(numStr, precision) {
    const m = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(numStr);
    if (!m) return null;

    const sign = m[1] === '-' ? '-' : '';
    let intPart = m[2];
    let frac = m[3] || '';

    if (frac.length < precision) {
        frac = frac.padEnd(precision, '0');
    } else if (frac.length > precision) {
        const roundUp = frac.charCodeAt(precision) >= 0x35; // '5'
        frac = frac.slice(0, precision);
        if (roundUp) {
            // Increment the concatenated digit string at its last place.
            const digits = (intPart + frac).split('');
            let i = digits.length - 1;
            for (; i >= 0; i--) {
                if (digits[i] === '9') digits[i] = '0';
                else { digits[i] = String(Number(digits[i]) + 1); break; }
            }
            let joined = digits.join('');
            if (i < 0) joined = '1' + joined;
            const cut = joined.length - precision;
            intPart = precision ? joined.slice(0, cut) : joined;
            frac    = precision ? joined.slice(cut) : '';
        }
    }

    // Strip leading zeros but keep a single one before the decimal point.
    intPart = intPart.replace(/^0+(?=\d)/, '');
    return precision ? `${sign}${intPart}.${frac}` : `${sign}${intPart}`;
}

/**
 * Rewrite an asset string's symbol via `map`, normalising precision, without
 * touching the digits numerically.
 *
 * Short-circuits in two cases, both of which cover the current PIXA/PXS/VESTS
 * configuration where every symbol maps to itself: the whole translation layer
 * being an identity, and an individual symbol mapping to itself. This matters
 * because the translate helpers run on ~75 call sites, several of them per
 * post at feed scale.
 *
 * @param {string} assetStr
 * @param {Record<string,string>} map
 * @returns {string}
 */
function swapAssetSymbol(assetStr, map) {
    if (ASSET_TRANSLATION_IS_IDENTITY) return assetStr;
    if (typeof assetStr !== 'string') return assetStr;

    const sp = assetStr.trim().lastIndexOf(' ');
    if (sp < 1) return assetStr;

    const trimmed = assetStr.trim();
    const amountStr = trimmed.slice(0, sp);
    const symbol = trimmed.slice(sp + 1);

    const target = map[symbol];
    if (!target) return assetStr;

    const precision = ASSET_PRECISION[target] ?? ASSET_PRECISION[symbol] ?? 3;
    const reprecisioned = reprecisionDecimalString(amountStr, precision);
    if (reprecisioned === null) return assetStr;   // malformed — pass through

    if (target === symbol && reprecisioned === amountStr) return assetStr;
    return `${reprecisioned} ${target}`;
}

/**
 * Translate an asset string from blockchain symbols to display symbols.
 * Used when sanitizing data coming FROM the chain (e.g. TESTS → PXA).
 * If the symbol is not in the translation map, returns the asset as-is.
 *
 * @param {string} assetStr - e.g. "100.000 TESTS"
 * @returns {string} e.g. "100.000 PXA"
 */
function translateAssetFromChain(assetStr) {
    return swapAssetSymbol(assetStr, ASSET_MAP_FROM_CHAIN);
}

/**
 * Translate an asset string from display symbols to blockchain symbols.
 * Used when preparing data FOR broadcast operations (e.g. PXA → TESTS).
 * If the symbol is not in the translation map, returns the asset as-is.
 *
 * @param {string} assetStr - e.g. "100.000 PXA"
 * @returns {string} e.g. "100.000 TESTS"
 */
function translateAssetToChain(assetStr) {
    return swapAssetSymbol(assetStr, ASSET_MAP_TO_CHAIN);
}

// ============================================
// CONTENT TYPE DETECTION
// ============================================

/**
 * Detect whether a post body is a pixel art post (pure base64 image)
 * or a blog post (HTML/markdown content).
 *
 * Pixel art posts: body is a raw `data:image/...;base64,...` data URI.
 * Blog posts: body is HTML or markdown text.
 *
 * @param {string} body - Raw post body from chain
 * @returns {'pixel_art'|'blog'}
 */
function detectContentType(body) {
    if (!body || typeof body !== 'string') return 'blog';
    const trimmed = body.trim();
    // Pure base64 image data URI — pixel art post
    if (trimmed.startsWith('data:image/') && !trimmed.includes('<') && !trimmed.includes('\n')) {
        return 'pixel_art';
    }
    return 'blog';
}

// ============================================
// VALIDATORS (v3.5.0) — JS-side format checks
// ============================================

// ── Promotion memos ─────────────────────────────────────────────────────
// A promotion names its post in the memo of the transfer to `null`. Pixamind
// lists the memos it counts (features.promotion_memos of pixamind_api.get_info)
// under these names; up to 1.0.0 it listed none and counted the short one
// only. BroadcastAPI#promotionMemo writes the address where the node lists it.
const PROMOTION_MEMO_ADDRESS = '/category/@author/permlink';
// How long one answer of the node serves (CommunitiesAPI#getPromotionMemos):
// a promotion asks twice within seconds; a node upgraded meanwhile is
// followed within the minute, without a reload.
const PROMOTION_MEMOS_TTL_MS = 60 * 1000;
// How long promotionMemo waits for that answer before it writes the short memo.
const PROMOTION_MEMOS_WAIT_MS = 4000;

// Hoisted whitelist for safe_community_role (checked once per post/comment
// at feed scale — keep it allocation-free and O(1)).
const COMMUNITY_ROLES = new Set(['owner', 'admin', 'mod', 'member', 'guest', 'muted']);

const VALIDATORS = {
    safe_asset: (s) => {
        if (typeof s !== 'string') return null;
        return /^\d{1,15}\.\d{3,6} [A-Z]{3,6}$/.test(s) ? s : null;
    },
    safe_permlink: (s) => {
        if (typeof s !== 'string') return null;
        const t = s.trim().toLowerCase();
        return /^[a-z0-9][a-z0-9\-]{0,255}$/.test(t) ? t : null;
    },
    /**
     * A post's category as one segment of its address,
     * "/category/@author/permlink" (the memo of a promotion), or null when it
     * cannot be written as one. To the letter: no trim, no lower-casing — an
     * address with another category is not this post's address. A post
     * entity keeps 64 characters of its category at most (sanitizePost), so
     * one of that length may have been cut and is refused as well.
     */
    safe_category_segment: (s) => (typeof s === 'string' && /^[a-z0-9][a-z0-9\-]{0,62}$/.test(s) ? s : null),
    safe_url_path: (s) => {
        if (typeof s !== 'string') return null;
        const t = s.trim();
        return /^\/@[a-z0-9][a-z0-9.\-]{1,15}\/[a-z0-9][a-z0-9\-]{0,255}(#.*)?$/.test(t) ? t : null;
    },
    safe_pubkey: (s) => {
        if (typeof s !== 'string') return null;
        return /^PIX[1-9A-HJ-NP-Za-km-z]{46,53}$/.test(s) ? s : null;
    },
    /**
     * Convert an ISO-8601 date string to a millisecond timestamp (integer).
     * Returns 0 for invalid/missing dates so `new Date(ts)` always works.
     * Blockchain dates are UTC with no trailing "Z" — we append it.
     */
    safe_timestamp: (s) => {
        if (typeof s === 'number' && Number.isFinite(s)) return s;
        if (typeof s !== 'string') return 0;
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s)) return 0;
        const ms = Date.parse(s.endsWith('Z') ? s : s + 'Z');
        return Number.isFinite(ms) ? ms : 0;
    },
    safe_number: (v) => {
        return (typeof v === 'number' && Number.isFinite(v)) ? v : null;
    },
    safe_bool: (v) => {
        return (typeof v === 'boolean') ? v : null;
    },
    safe_numeric_string: (s) => {
        if (typeof s !== 'string') return null;
        return /^-?\d{1,30}$/.test(s) ? s : null;
    },
    safe_percent: (v) => {
        if (typeof v !== 'number') return null;
        return (Number.isInteger(v) && v >= 0 && v <= 10000) ? v : null;
    },
    safe_beneficiary: (b) => {
        if (!b || typeof b !== 'object') return null;
        const account = VALIDATORS.safe_username_js(b.account);
        const weight = VALIDATORS.safe_percent(b.weight);
        if (!account || weight === null) return null;
        return { account, weight };
    },
    safe_username_js: (s) => {
        if (typeof s !== 'string') return null;
        const t = s.trim().toLowerCase();
        if (t.length < 3 || t.length > 16) return null;
        if (!/^[a-z][a-z0-9.\-]{2,15}$/.test(t)) return null;
        if (/[.\-]{2}/.test(t)) return null;
        if (/[.\-]$/.test(t)) return null;
        return t;
    },
    safe_manabar: (m) => {
        if (!m || typeof m !== 'object') return null;
        return {
            current_mana: String(m.current_mana || '0'),
            last_update_time: VALIDATORS.safe_number(m.last_update_time) ?? 0,
        };
    },
    /**
     * Validate an Authority object { weight_threshold, account_auths, key_auths }.
     * These are structured chain data — NOT user-supplied text.
     */
    safe_authority: (auth) => {
        if (!auth || typeof auth !== 'object') return null;
        return {
            weight_threshold: VALIDATORS.safe_number(auth.weight_threshold) ?? 1,
            account_auths: Array.isArray(auth.account_auths)
                ? auth.account_auths.filter(a => Array.isArray(a) && a.length === 2 && typeof a[0] === 'string')
                : [],
            key_auths: Array.isArray(auth.key_auths)
                ? auth.key_auths.filter(a => Array.isArray(a) && a.length === 2 && typeof a[0] === 'string')
                : [],
        };
    },
    /**
     * Validate a single active_vote entry.
     * { voter, weight, percent, rshares, time } — voter is a username, rest are numbers/strings.
     */
    safe_active_vote: (v, sanitizeUsername) => {
        if (!v || typeof v !== 'object') return null;
        const voter = sanitizeUsername ? sanitizeUsername(v.voter) : VALIDATORS.safe_username_js(v.voter);
        if (!voter) return null;
        return {
            voter,
            weight:  VALIDATORS.safe_number(v.weight) ?? 0,
            // Vote percent (−10 000…10 000) when the row carries it — condenser
            // rows do (as a string), bridge rows don't → null. With rshares at 0
            // it is the only field telling a withdrawn vote (0 %) from the
            // upvote of an account below the dust threshold; the frontend's
            // voteSign() (utils/voteValue) reads it.
            percent: VALIDATORS.safe_number(typeof v.percent === 'string' ? Number(v.percent) : v.percent),
            rshares: VALIDATORS.safe_numeric_string(String(v.rshares || '0')) || '0',
            time:    VALIDATORS.safe_timestamp(v.time),
        };
    },
    /**
     * Bridge-style post moderation stats block.
     * Shape: { gray, hide, is_pinned, flag_weight, total_votes }
     * All fields optional; missing → safe defaults. Always returns a non-null
     * object so downstream code can read `stats.hide` without guarding.
     */
    safe_stats: (s) => {
        if (!s || typeof s !== 'object') {
            return { gray: false, hide: false, is_pinned: false, flag_weight: 0, total_votes: 0 };
        }
        return {
            gray:        VALIDATORS.safe_bool(s.gray) ?? false,
            hide:        VALIDATORS.safe_bool(s.hide) ?? false,
            is_pinned:   VALIDATORS.safe_bool(s.is_pinned) ?? false,
            flag_weight: VALIDATORS.safe_number(s.flag_weight) ?? 0,
            total_votes: VALIDATORS.safe_number(s.total_votes) ?? 0,
        };
    },
    /**
     * Community role string. HIVE bridge uses: 'owner' | 'admin' | 'mod' |
     * 'member' | 'guest' | 'muted'. Unknown values → empty string.
     */
    safe_community_role: (s) => {
        if (typeof s !== 'string') return '';
        const t = s.trim().toLowerCase();
        return COMMUNITY_ROLES.has(t) ? t : '';
    },
};

// ============================================
// Custom Error Classes
// ============================================

export class PixaAPIError extends Error {
    constructor(message, code, data = null) {
        super(message);
        this.name = 'PixaAPIError';
        this.code = code;
        this.data = data;
    }
}

class KeyNotFoundError extends PixaAPIError {
    constructor(account, keyType) {
        super(`Key not found for ${account}/${keyType}`, 'KEY_NOT_FOUND', { account, keyType });
        this.name = 'KeyNotFoundError';
    }
}

class VaultNotInitializedError extends PixaAPIError {
    constructor() {
        super('Vault not initialized. Call initializeVault() first.', 'VAULT_NOT_INITIALIZED');
        this.name = 'VaultNotInitializedError';
    }
}

// SessionExpiredError, SessionNotFoundError → see ./session-manager.js

// ============================================
// Utility Functions
// ============================================

const yieldToEventLoop = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * @deprecated Use CryptoUtils.getRandomBytes() directly. Kept as a local
 * delegate for backward compatibility with call sites throughout this file.
 */
const getRandomBytes = (length) => CryptoUtils.getRandomBytes(length);

/**
 * @deprecated Use CryptoUtils.bytesToHex() directly.
 */
const bytesToHex = (bytes) => CryptoUtils.bytesToHex(bytes);

/**
 * Normalize account name
 * @param {string|object} account
 * @returns {string|null}
 */
function normalizeAccount(account) {
    if (!account) return null;
    if (typeof account === 'string') return account.replace(/^@/, '').toLowerCase().trim() || null;
    const raw = account?.account || account?.name || '';
    return raw.replace(/^@/, '').toLowerCase().trim() || null;
}

// ── Signing-authority tables ─────────────────────────────────────────────────
// Hoisted to module scope as Sets, matching WEAK_PIN_SET and COMMUNITY_ROLES
// above: _inferKeyType() runs on every broadcast, and rebuilding two ~40-entry
// arrays per call for an O(n) .includes() scan is pure waste.

const ACTIVE_OPS = new Set([
    // Financial operations
    'transfer', 'transfer_to_vesting', 'withdraw_vesting',
    'delegate_vesting_shares', 'transfer_to_savings',
    'transfer_from_savings', 'cancel_transfer_from_savings',
    'recurrent_transfer',
    // Conversion & market operations
    'convert', 'collateralized_convert', 'limit_order_create',
    'limit_order_create2', 'limit_order_cancel',
    // Account operations
    'account_update', 'account_update2',
    'account_create', 'account_create_with_delegation',
    'create_claimed_account', 'claim_account',
    'set_withdraw_vesting_route',
    'request_account_recovery',
    // Witness & governance operations
    'account_witness_vote', 'account_witness_proxy',
    'witness_update', 'witness_set_properties',
    'feed_publish',
    // Escrow operations
    'escrow_transfer', 'escrow_approve',
    'escrow_dispute', 'escrow_release',
    // Proposal / DAO operations
    'create_proposal', 'update_proposal',
    'update_proposal_votes', 'remove_proposal',
    // NFTs (hardfork 31): every action of nft_operation — mint, list, unlist,
    // buy, transfer — is signed by its actor's active key
    'nft',
]);

const OWNER_OPS = new Set([
    'change_recovery_account', 'recover_account',
    'decline_voting_rights',
]);

// Privilege ordering — a transaction carries one signature, so a bundle is
// signed with the highest-privilege key any member operation requires.
const KEY_TYPE_RANK = Object.freeze({ posting: 0, active: 1, owner: 2 });

// ── Node liveness ────────────────────────────────────────────────────────────
// A transport failure means the node did not answer at all (DNS, TCP, TLS,
// a dead reverse proxy, a timeout). A JSON-RPC error means it DID answer —
// with a complaint about the request — and is proof of life, so it resets
// the failure counter rather than adding to it. dpixa's RPCError carries
// `jse_info`; fetch() failures are TypeErrors; aborts are AbortErrors.
const NODE_UNREACHABLE_THRESHOLD = 3;

function isTransportError(e) {
    if (!e) return false;
    if (e.jse_info || e.name === 'RPCError') return false;
    if (e instanceof TypeError) return true;
    if (e.name === 'AbortError' || e.name === 'TimeoutError') return true;
    return /failed to fetch|networkerror|network request failed|timed? ?out|econn|unreachable|\b50[234]\b/i
        .test(e.message || '');
}

// ============================================
// Main Pixa Proxy API Class
// ============================================

export class PixaProxyAPI {
    constructor() {
        // SHARED DB (Aug 2026): one LacertaDB instance for the whole app,
        // constructed in utils/settings.js with the turboSerial options that
        // used to live here (moved verbatim — SessionManager depends on
        // lacerta.serializer's byte-level config). Sharing the instance means
        // one connection pool over 'user_settings' and no cross-instance
        // coordination between the settings layer and this API.
        this.lacerta = lacerta;
        this.settingsDb = null;

        /** @type {SecureVault} Argon2id + ChaCha20-Poly1305 vault (v3, key-committing) */
        this.vault = null;
        /** @type {Promise|null} In-flight _ensureVault dedup guard */
        this._vaultPromise = null;

        /** @type {Client} Single unified client for all API calls */
        this.client = null;

        this.eventEmitter = new EventEmitter();
        this.initialized = false;

        // Organized API groups
        this.database = null;
        this.tags = null;
        this.blocks = null;
        this.globals = null;
        this.prices = null;
        this.accounts = null;
        this.market = null;
        this.authority = null;
        this.votes = null;
        this.content = null;
        this.witnesses = null;
        this.follow = null;
        this.broadcast = null;
        this.auth = null;
        this.formatter = null;
        this.blockchain = null;
        this.rc = null;
        this.communities = null;
        this.keys = null;
        this.transaction = null;
        this.jsonrpc = null;
        this.rewards = null;
        this.translation = null;
        this.nft = null;

        // Internal managers
        this.keyManager = null;
        this.sessionManager = null;
        this.contentSanitizer = new ContentSanitizer();
        this.paginationManager = new PaginationManager();

        // Sanitization pipeline (no persistence layer — sanitized entities
        // are returned directly to the caller, never written to LacertaDB).
        /** @type {SanitizationPipeline} */
        this.sanitizationPipeline = null;

        /** @type {ConnectivityMonitor} */
        this.connectivity = null;
        /** @type {BroadcastQueue} */
        this.broadcastQueue = null;

        this.config = { ...CONFIG };
        this.pendingValidations = new Map();

        /** @private Backing field for askVote getter/setter */
        this._askVote = false;
        /** @private Backing field for defaultVotingPower (0-100 percentage) */
        this._defaultVotingPower = 100;
    }

    /**
     * Whether broadcast.vote() should prompt the UI for weight confirmation
     * before broadcasting. When true, vote() emits 'vote_weight_required'
     * instead of broadcasting immediately.
     * @type {boolean}
     */
    get askVote() { return this._askVote; }
    set askVote(value) { this._askVote = Boolean(value); }

    /**
     * Default voting power percentage (0–100). Used by the vote weight dialog
     * as the initial slider position. A value of 33 means the slider starts
     * at +33% for upvotes or -33% for downvotes.
     * @type {number}
     */
    get defaultVotingPower() { return this._defaultVotingPower; }
    set defaultVotingPower(value) {
        this._defaultVotingPower = Math.max(0, Math.min(100, parseInt(value, 10) || 100));
    }

    /**
     * Infer the required key type from an operation name.
     * Used by BroadcastQueue to request the correct signing key.
     * @param {string} opType
     * @returns {'posting'|'active'|'owner'}
     * @private
     */
    _inferKeyType(opType) {
        if (OWNER_OPS.has(opType)) return 'owner';
        if (ACTIVE_OPS.has(opType)) return 'active';
        return 'posting';
    }

    /**
     * Infer the signing key type required by an entire operation bundle.
     *
     * FIX: a transaction carries a single signature, so a bundle that mixes
     * authorities (e.g. [['comment', …], ['transfer', …]]) must be signed
     * with the highest-privilege key any member operation requires. Callers
     * used to inspect `operations[0]` only, which queued such a bundle under
     * 'posting' and failed at broadcast with "Missing Authority".
     *
     * @param {Array<[string, object]>} operations
     * @returns {'posting'|'active'|'owner'}
     * @private
     */
    _inferKeyTypeForOps(operations) {
        if (!Array.isArray(operations) || operations.length === 0) return 'posting';

        let best = 'posting';
        for (const op of operations) {
            const opType = Array.isArray(op) ? op[0] : op?.[0];
            const type = this._inferKeyType(opType);
            if (KEY_TYPE_RANK[type] > KEY_TYPE_RANK[best]) best = type;
            if (best === 'owner') break;   // nothing outranks owner
        }
        return best;
    }

    /**
     * Route every dpixa broadcast through
     * condenser_api.broadcast_transaction_synchronous.
     *
     * dpixa builds, signs and sends a transaction as
     * sendOperations() → sign() → send(); broadcast.vote/comment/transfer/…
     * are thin wrappers over sendOperations(). Only the last RPC changes:
     * the fork's send() calls condenser_api.broadcast_transaction and returns
     * `{ id }` merged with the node's empty `{}` the moment the node has the
     * tx in its mempool. Upstream dhive calls the synchronous variant here;
     * this restores that behaviour without patching the library.
     *
     * Contract of the replacement:
     *   - resolves { id, block_num, trx_num, rc_cost } once the node has
     *     applied a block containing the tx (condenser_api holds the HTTP
     *     request until its on_post_apply_block sees the txid) — typically
     *     1.5–4 s; the response includes the node-computed transaction id;
     *   - throws PixaAPIError('TX_EXPIRED', { id, block_num }) when the node
     *     answers { expired: true }, i.e. a block whose timestamp passed the
     *     tx's expiration arrived first (~60 s with dpixa's default
     *     expireTime). Callers, _send() and the BroadcastQueue already treat
     *     a throw as a failed broadcast; the queue re-signs a fresh tx on
     *     retry, so it never re-posts the same txid;
     *   - node-side rejections (auth, RC, duplicate, expiration checks on
     *     accept) throw exactly as before — they happen before the wait.
     *
     * The original fire-and-forget send() stays reachable as
     * `client.broadcast.sendAsync()` for callers that explicitly want
     * mempool-accept semantics. Idempotent: safe to call again on a
     * re-created client.
     *
     * Timing notes. dpixa exempts broadcast_transaction* methods from its
     * per-attempt fetch timeout and browsers do not time out fetch(), so the
     * client side waits as long as needed. The reverse proxy in front of the
     * node must not cut the request first: pixagram-node's nginx has
     * proxy_read_timeout 30s, which covers the success path but not the
     * expiry path — raise it to 90s before enabling this in production. A
     * proxy-side 504 is retried by dpixa's retryingFetch with the SAME signed
     * tx; hived then throws "Transaction is a duplicate" and, as a side
     * effect, erases the still-waiting first request's callback.
     *
     * @param {import('@pixagram/dpixa').Client} client
     * @private
     */
    _installSynchronousSend(client) {
        const broadcast = client?.broadcast;
        if (!broadcast || broadcast.__pixaSynchronousSend) return;

        const originalSend = typeof broadcast.send === 'function'
            ? broadcast.send.bind(broadcast)
            : null;

        broadcast.send = async (transaction) => {
            const result = await client.call(
                'condenser_api',
                'broadcast_transaction_synchronous',
                [transaction]
            );

            if (result && result.expired === true) {
                throw new PixaAPIError(
                    `Transaction ${result.id} expired before being included in a block`,
                    'TX_EXPIRED',
                    { id: result.id, block_num: result.block_num }
                );
            }

            // { id, block_num, trx_num, rc_cost?, expired: false }
            return result;
        };

        if (originalSend) broadcast.sendAsync = originalSend;
        broadcast.__pixaSynchronousSend = true;
    }

    /**
     * Watch every RPC for a node that has stopped answering.
     *
     * Wraps `client.call` — the one funnel every API group and every
     * broadcast goes through — and counts CONSECUTIVE transport failures
     * (see isTransportError). At NODE_UNREACHABLE_THRESHOLD it emits
     * `node_unreachable` { url, reason } exactly once for this client;
     * pages/Index.js listens and fails over to the fastest working
     * DEFAULT_NODES entry — in memory only, the saved setting is untouched —
     * which tears this instance down and brings a new one up. Any answer
     * from the node, including a JSON-RPC error, resets the counter.
     *
     * Not emitted while the browser itself reports offline: with no network
     * at all, every node would "fail" and the offline queue is the right
     * answer, not a node switch. Idempotent per client.
     *
     * @param {import('@pixagram/dpixa').Client} client
     * @param {string} nodeUrl — the endpoint this client was built for
     * @private
     */
    _installNodeWatch(client, nodeUrl) {
        if (!client || client.__pixaNodeWatch || typeof client.call !== 'function') return;

        const originalCall = client.call.bind(client);
        let failures = 0;
        let reported = false;

        client.call = async (...args) => {
            try {
                const result = await originalCall(...args);
                failures = 0;
                return result;
            } catch (e) {
                if (isTransportError(e)) {
                    failures++;
                    const browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
                    if (!reported && browserOnline && failures >= NODE_UNREACHABLE_THRESHOLD && !this._released) {
                        reported = true;
                        console.warn(`[PixaProxyAPI] Node ${nodeUrl} unreachable (${failures} consecutive transport failures):`, e.message);
                        try {
                            this.eventEmitter.emit('node_unreachable', { url: nodeUrl, reason: e.message || 'unreachable' });
                        } catch (_) { /* listener error — never mask the RPC failure */ }
                    }
                } else {
                    failures = 0;
                }
                throw e;
            }
        };
        client.__pixaNodeWatch = true;
    }

    updateConfig(newConfig) {
        this.config = { ...this.config, ...newConfig };
        if (this.keyManager && newConfig.PIN_TIMEOUT !== undefined) {
            this.keyManager.setPinTimeout(newConfig.PIN_TIMEOUT);
        }
        if (this.sessionManager && newConfig.SESSION_TIMEOUT !== undefined) {
            this.sessionManager.setSessionTimeout(newConfig.SESSION_TIMEOUT);
        }
        if (this.contentSanitizer && newConfig.internalDomains) {
            this.contentSanitizer.setInternalDomains(newConfig.internalDomains);
        }
        if (this.contentSanitizer && newConfig.imageProxyBase !== undefined) {
            this.contentSanitizer.setImageProxyBase(newConfig.imageProxyBase);
        }
    }

    async initialize(config = {}) {
        try {
            if (config.sessionTimeout) this.config.SESSION_TIMEOUT = config.sessionTimeout;
            if (config.pinTimeout) this.config.PIN_TIMEOUT = config.pinTimeout;
            if (typeof config.translateEndpoint === 'string') this.config.TRANSLATE_ENDPOINT = config.translateEndpoint;
            if (typeof config.translateTurnstileSiteKey === 'string') this.config.TRANSLATE_TURNSTILE_SITE_KEY = config.translateTurnstileSiteKey;

            // ── Phase 0a′: Kick the IDB work off FIRST ─────────────────────
            // The warm-start probe and the user_settings open are independent
            // of the sanitizer/dpixa modules, but they used to run only AFTER
            // both chunk downloads completed — serializing all of the IDB
            // latency behind the network. Started here, the whole IDB side
            // runs UNDER the chunk fetches and is normally resolved by the
            // time Phase 1 joins it. Internal order (probe strictly before
            // getDatabase) is preserved, so the probe can never observe a
            // database that this same call is about to create.
            const idbPrep = (async () => {
                // SECURITY (v4.3 — L3): Warm-start detection via IDB probe
                // instead of localStorage. localStorage is synchronous,
                // blocking, and readable by any same-origin script. The schema
                // version flag reveals that LacertaDB is initialized — useful
                // for targeted attacks.
                //
                // v4.4: Probe targets user_settings (the only persistent DB now).
                //
                // SHARED DB NOTE: utils/settings.js now opens this same
                // database at script evaluation, so on a completely fresh
                // browser the probe can report "warm" before OUR collections
                // exist. The getCollection('sessions') integrity check after
                // Phase 1 is what keeps that honest — it drops us to the cold
                // schema path whenever the probe's answer was about a DB that
                // only the settings layer has touched so far.
                let warm = false;
                try {
                    warm = await new Promise((resolve) => {
                        const req = indexedDB.open('user_settings');
                        req.onupgradeneeded = () => { req.transaction.abort(); resolve(false); };
                        req.onsuccess = () => { req.result.close(); resolve(true); };
                        req.onerror = () => resolve(false);
                    });
                } catch (_) {}
                // v4.4: pixa_cache is no longer opened. Nothing is persisted
                // beyond user settings, sessions, vault config, and the offline
                // broadcast outbox — all of which live in user_settings.
                const db = await this.lacerta.getDatabase('user_settings');
                return { warm, db };
            })();
            // Mark handled so a rejection during the module downloads below
            // can't surface as an unhandledrejection before Phase 1 awaits it
            // (the await still rethrows into this try/catch as before).
            idbPrep.catch(() => {});

            // ── Phase 0a: Lazy-load dependencies via JSLoader (parallel) ──
            const [sanitizerModule, dpixaModule] = await Promise.all([
                JSLoader(() => import('./sanitizer')).then(mod => {
                    pixaContentInit    = mod.default;
                    wasmSanitizePost   = mod.sanitizePost;
                    wasmSanitizeComment = mod.sanitizeComment;
                    wasmSetImageProxyBase = mod.setImageProxyBase || null;
                    wasmSafeProfileImage  = mod.safeProfileImage || null;
                    wasmInspectImageDataUri = mod.inspectImageDataUri || null;
                    wasmSanitizeMemo   = mod.sanitizeMemo;
                    wasmSafeJson       = mod.safeJson;
                    wasmSafeString     = mod.safeString;
                    wasmExtractPlainText   = mod.extractPlainText;
                    wasmSummarizeContent   = mod.summarizeContent;
                    wasmSanitizeUsername   = mod.sanitizeUsername;
                    wasmSanitizeForInjection = mod.sanitizeForInjection;
                    return mod;
                }),
                JSLoader(() => import('@pixagram/dpixa/dist/dpixa')).then(mod => {
                    Client             = mod.Client;
                    PrivateKey         = mod.PrivateKey;
                    PublicKey          = mod.PublicKey;
                    Signature          = mod.Signature;
                    cryptoUtils        = mod.cryptoUtils;
                    Asset              = mod.Asset;
                    Price              = mod.Price;
                    Memo               = mod.Memo;
                    utils              = mod.utils;
                    Types              = mod.Types;
                    BlockchainMode     = mod.BlockchainMode;
                    getVestingSharePrice = mod.getVestingSharePrice;
                    getVests           = mod.getVests;
                    VERSION            = mod.VERSION;
                    DEFAULT_CHAIN_ID   = mod.DEFAULT_CHAIN_ID;
                    NETWORK_ID         = mod.NETWORK_ID;
                    return mod;
                }),
            ]);

            // ── Phase 0b: Fire WASM compile immediately (overlaps everything below) ──
            const wasmPromise = this.contentSanitizer.initialize(config.wasmPath || undefined)
                .then(() => {
                    if (config.internalDomains) {
                        this.contentSanitizer.setInternalDomains(config.internalDomains);
                    }
                    if (config.imageProxyBase !== undefined) {
                        this.contentSanitizer.setImageProxyBase(config.imageProxyBase);
                    }
                });

            // ── Phase 1: Join the IDB work started in Phase 0a′ ──
            // (Probe + open ran under the module downloads above, so this
            // await is normally already resolved.)
            const idbReady = await idbPrep;
            let isWarmStart = idbReady.warm;
            this.settingsDb = idbReady.db;

            // Verify DB integrity on warm start (one fast probe — ~3ms)
            if (isWarmStart) {
                try {
                    await this.settingsDb.getCollection('sessions');
                } catch (_) {
                    // DB was evicted/cleared — probe was stale
                    isWarmStart = false;
                }
            }

            // ── Sync: Client + API groups (no I/O — microseconds) ──
            const nodes = config.nodes || this.config.DEFAULT_NODES;
            const clientOptions = {};

            if (config.chainId || this.config.CHAIN_ID) {
                clientOptions.chainId = config.chainId || this.config.CHAIN_ID;
            }
            if (config.addressPrefix || this.config.ADDRESS_PREFIX) {
                clientOptions.addressPrefix = config.addressPrefix || this.config.ADDRESS_PREFIX;
            }
            if (config.timeout) {
                clientOptions.timeout = config.timeout;
            }
            if (config.failoverThreshold) {
                clientOptions.failoverThreshold = config.failoverThreshold;
            }

            // Initialize single unified client
            this.client = new Client(
                Array.isArray(nodes) ? nodes : [nodes],
                clientOptions
            );

            // v4.5.0: every broadcast resolves on inclusion in a block, not on
            // mempool acceptance. See _installSynchronousSend() for the contract.
            this._installSynchronousSend(this.client);
            // Dead-node detection → `node_unreachable` (see _installNodeWatch).
            this._installNodeWatch(this.client, Array.isArray(nodes) ? nodes[0] : nodes);

            // Initialize all API groups
            this.database = new DatabaseAPI(this);
            this.tags = new TagsAPI(this);
            this.blocks = new BlocksAPI(this);
            this.globals = new GlobalsAPI(this);
            this.prices = new PricesAPI(this);
            this.accounts = new AccountsAPI(this);
            this.market = new MarketAPI(this);
            this.authority = new AuthorityAPI(this);
            this.votes = new VotesAPI(this);
            this.content = new ContentAPI(this);
            this.witnesses = new WitnessesAPI(this);
            this.follow = new FollowAPI(this);
            this.broadcast = new BroadcastAPI(this);
            this.auth = new AuthAPI(this);
            this.formatter = new FormatterAPI(this);
            this.blockchain = new BlockchainAPI(this);
            this.rc = new ResourceCreditsAPI(this);
            this.communities = new CommunitiesAPI(this);
            this.keys = new AccountByKeyAPI(this);
            this.transaction = new TransactionStatusAPI(this);
            this.jsonrpc = new JsonRpcAPI(this);
            this.rewards = new RewardsAPI(this);
            this.translation = new TranslationAPI(this);
            this.nft = new NftAPI(this);

            this.keyManager = new KeyManager(this.eventEmitter, this.config);
            this.sessionManager = new SessionManager(this.settingsDb, this.config, {
                vault: null, // Set after _ensureVault()
                // v6.2: TurboSerial for DeviceKeyManager — payload bytes are
                // serialized without JSON/string intermediaries, so plaintext
                // key material stays in zeroable Uint8Array form end to end.
                serializer: this.lacerta.serializer,
            });

            // ── Connectivity monitor + offline broadcast queue ──
            this.connectivity = new ConnectivityMonitor({
                heartbeatUrl: null, // Set to API node health endpoint if available
                heartbeatInterval: 30_000,
            });
            this.connectivity.initialize(this.eventEmitter);

            // ── Phase 2: Schema setup ──
            if (isWarmStart) {
                // WARM: Collections + indexes already exist.
                // Only init managers (they need collection handles — parallel).
                await Promise.all([
                    this.keyManager.setDependencies(this.settingsDb),
                    this.sessionManager.initialize(this.eventEmitter),
                ]);
            } else {
                // COLD: Full schema setup — settings collections + managers in one parallel batch.
                // pq_vault_config: stores cached Argon2id auto-tune benchmark
                // ({ memoryKib, iterations, parallelism, label, measuredMs, tunedAt }).
                // Must be ensured here — _initVaultCore() writes to it on first launch,
                // and without this entry the write throws "Collection not found" and
                // the benchmark re-runs on every page load.
                //
                // broadcast_queue: persists the offline broadcast outbox (durable
                // user-initiated transactions waiting for connectivity).
                const settingsCollections = [
                    'sessions',
                    'preferences',
                    'accounts_registry',
                    'notification_reads',
                    'pq_vault_config',
                    'broadcast_queue',
                ];

                await Promise.all([
                    this._setupCollectionGroup(this.settingsDb, settingsCollections, 'settings'),
                    this.keyManager.setDependencies(this.settingsDb),
                    this.sessionManager.initialize(this.eventEmitter),
                ]);

                // Warm-start stamp no longer needed — IDB probe is self-detecting
            }

            // ── Phase 3: Await WASM (likely already resolved during DB + schema work) ──
            try {
                await wasmPromise;
            } catch (wasmError) {
                // SECURITY FIX (v3.5.2): WASM sanitizer is mandatory for safe
                // content rendering. Without it, content cannot be served safely.
                if (config.allowDegradedSanitizer) {
                    console.warn('[PixaProxyAPI] pixa-content WASM init failed — DEGRADED MODE:', wasmError.message);
                } else {
                    throw new PixaAPIError(
                        'Content sanitizer (WASM) failed to initialize. Cannot serve content safely.',
                        'SANITIZER_INIT_FAILED',
                        { message: wasmError.message }
                    );
                }
            }

            /** @type {boolean} Whether the WASM sanitizer is operational */
            this.sanitizerReady = this.contentSanitizer.ready;

            // SECURITY PATCH (v3.5.2-patched): Only create the sanitization
            // pipeline when WASM is operational. If WASM failed and
            // allowDegradedSanitizer was set, pipeline stays null — API
            // fallback paths will refuse to serve raw data (fail-closed).
            //
            // v4.4: No persistence layer is installed on top of the pipeline.
            // Sanitized entities are returned directly to the caller; nothing
            // is written to LacertaDB. Every query hits the network and gets
            // fresh sanitized data.
            if (this.sanitizerReady) {
                this.sanitizationPipeline = new SanitizationPipeline(this.contentSanitizer, this.formatter);
            } else {
                this.sanitizationPipeline = null;
                console.warn('[PixaProxyAPI] Sanitization pipeline DISABLED — WASM sanitizer not ready');
            }

            this.initialized = true;

            // ── BroadcastQueue: offline-aware operation queue ──
            // v4.4: Moved from pixa_cache → user_settings. The queue holds
            // user-initiated transactions waiting for connectivity, which is
            // durable user data — not derived/cacheable content.
            try {
                this.broadcastQueue = new BroadcastQueue(
                    this.settingsDb,
                    this.connectivity,
                    this.eventEmitter,
                    { maxRetries: 3, maxAge: 24 * 60 * 60 * 1000 }
                );
                // Wired before initialize(): its connectivity listener can
                // start a drain.
                this._wireBroadcastQueue(this.broadcastQueue);
                await this.broadcastQueue.initialize();
            } catch (e) {
                console.warn('[PixaProxyAPI] BroadcastQueue initialization failed:', e.message);
                this.broadcastQueue = null;
            }

            // ── Phase 4: Vault WASM — fire-and-forget (auto-tune cached after first run) ──
            this._ensureVault(config).then(vault => {
                this.sessionManager.vault = vault;
            }).catch(pqErr => {
                console.warn('[PixaProxyAPI] Vault pre-load deferred:', pqErr.message || pqErr);
            });

            this._wireSessionEvents();

            console.log('[PixaProxyAPI] Initialized successfully v4.14.0');
            return this;
        } catch (error) {
            console.error('[PixaProxyAPI] Initialization failed:', error);
            throw new PixaAPIError('Initialization failed', 'INIT_FAILED', { message: error.message });
        }
    }

    /**
     * Wire the offline broadcast queue to this API: how a queued entry is
     * signed and sent, whether the session is locked, and (v4.8,
     * broadcast-queue v2.1) which account is active — only its entries are
     * drained. Called by initialize(); split out so it can be exercised alone.
     * @param {BroadcastQueue} queue
     * @private
     */
    _wireBroadcastQueue(queue) {
        // Wire the actual broadcast function
        queue.broadcastFn = async (opType, operations, meta) => {
            // v4.8: released (a node switch replaced this instance): its keys
            // are gone, and a prompt from here would reach no listener — the
            // entry waits for the new instance (no retry used up).
            if (this._released) throw new PixaAPIError('This API instance was released', 'KEY_NOT_AVAILABLE');
            const active = this.sessionManager?.getCurrentAccountSync() || null;
            const account = normalizeAccount(meta.account) || active;
            if (!account) throw new PixaAPIError('No active account for broadcast', 'NO_ACCOUNT');

            const keyType = meta.keyType || this._inferKeyType(opType);
            // v6.3: no touchActivity() here — a queue drain is not user
            // presence and must not extend the PIN window. isLockedFn
            // (below) keeps a locked session from draining at all.

            // Key as a YOLOBuffer. SessionManager only when it holds THIS
            // account (it used to be asked regardless of meta.account and
            // would sign with the current account's key); KeyManager's
            // encrypted cache otherwise.
            let keyBuf = null;
            if (account === active) {
                try { keyBuf = this.sessionManager.getKeyAsYOLO(keyType); } catch (_) { keyBuf = null; }
                if (!keyBuf) keyBuf = await this.keyManager.getKeyIfAvailableAsBuffer(account, keyType);
                if (!keyBuf) {
                    // Not at hand (an active-key operation after a reload,
                    // say): ask only where the user can see it. In a hidden
                    // tab the prompt waited unseen for a minute — holding the
                    // queue's lock (broadcast-queue v2.1) — then used up a
                    // retry; the entry waits for a drain in a visible tab.
                    if (globalThis.document?.visibilityState === 'hidden') {
                        throw new PixaAPIError(`The ${keyType} key of @${account} is not at hand in this tab`, 'KEY_NOT_AVAILABLE', { account, keyType });
                    }
                    keyBuf = await this.keyManager.requestKeyBuffer(account, keyType);
                }
            } else {
                // v4.8: another account (parked, or logged out). A drain
                // runs in the background: never ask for that account's
                // key from here — only a key already at hand is used
                // (one entered for this account in this tab). Otherwise
                // the entry waits for its account (broadcast-queue
                // v2.1 keeps it pending, no retry used up).
                keyBuf = await this.keyManager.getKeyIfAvailableAsBuffer(account, keyType);
                if (!keyBuf) throw new PixaAPIError(`@${account} is not the active account`, 'ACCOUNT_NOT_ACTIVE', { account });
            }

            return this._broadcastOperations(operations, keyBuf);
        };

        // FIX (v5.0): Inject session lock checker so drain can detect
        // PIN-locked state and prompt the user instead of failing silently.
        queue.isLockedFn = () => this.sessionManager?.isLocked ?? false;
        // v4.8: a drain sends the active account's entries only
        // (broadcast-queue v2.1); each entry records its signer.
        if ('activeAccountFn' in Object.getPrototypeOf(queue)) {
            queue.activeAccountFn = () => this.sessionManager?.currentAccount || null;
        }
        // v4.8: what waited in a hidden tab — a confirmation, a key to ask
        // for — goes out once the user is back on the page.
        const doc = globalThis.document;
        if (!this._onPageVisible && doc && typeof doc.addEventListener === 'function') {
            this._onPageVisible = () => {
                if (doc.visibilityState === 'visible') this._drainQueueFor(this.sessionManager?.currentAccount);
            };
            doc.addEventListener('visibilitychange', this._onPageVisible);
        }
    }

    /**
     * Wire KeyManager ↔ SessionManager and the session lifecycle listeners.
     * Called once by initialize(); split out (v4.8) so the session layer can be
     * exercised without the sanitizer/dpixa bootstrap.
     * @private
     */
    _wireSessionEvents() {
        // Wire KeyManager ↔ SessionManager
        this.keyManager.setSessionManager(this.sessionManager);
        this.keyManager._unlockWithPin = this.unlockWithPin.bind(this);

        // v6.3: a SessionManager lock (timer or wall-clock deadline) must
        // reach KeyManager's encrypted cache too — it used to keep serving
        // keys via requestKey()/getKeyIfAvailable() after the PIN "expired".
        // Same for logout and session expiry, which never touched KeyManager.
        // v4.8: KeyManager holds the ACTIVE account's keys. When an account
        // leaves, its keys go; if another account is already active by the
        // time the event arrives (an expiry settled after a switch), only the
        // departed account's entries go, not the new active account's.
        const dropKeys = (account) => {
            const km = this.keyManager;
            if (!km) return;
            const gone = normalizeAccount(account);
            const active = this.sessionManager?.currentAccount || null;
            if (gone && active && active !== gone && km.activeAccount !== gone) {
                try { km.forgetAccount(gone); } catch (_) {}
                return;
            }
            try { km.lock(); } catch (_) {}
        };
        this.eventEmitter.on(PixaEvents.PIN.LOCKED, ({ account } = {}) => {
            console.debug(`[PixaProxyAPI] PIN locked for ${account}`);
            dropKeys(account);
        });
        // Who takes over when the active account leaves (logout, expiry, a
        // logout in another tab, a PIN wipe) is decided inside SessionManager
        // (session-manager v7): Session.ENDED { reason, next, switching } and
        // then `account_switched` { reason, replaces } — the listener below
        // loads the newcomer's keys. This class used to pick the successor
        // itself, outside SessionManager's queue, where a switch landing in
        // between made logout() end the wrong account.
        this.eventEmitter.on(PixaEvents.Session.ENDED, (data) => dropKeys(data?.account));
        this.eventEmitter.on(PixaEvents.Session.EXPIRED, (data) => dropKeys(data?.account));
        // Keys gone from SessionManager without a call from here (deadline,
        // another tab): KeyManager's copy goes at once, not when the outcome
        // has been read back from IndexedDB.
        this.eventEmitter.on(AccountEvents.DEACTIVATED, (data) => dropKeys(data?.account));
        // ... and comes back if the session turned out to be alive (another
        // tab had kept it in use: 'refreshed'), or was reloaded from its row
        // (re-login or PIN removed in another tab: 'replaced').
        this.eventEmitter.on(PixaEvents.Session.RESUMED, (data) => {
            if (!data?.account || (data.reason !== 'refreshed' && data.reason !== 'replaced')) return;
            this._accountSync = this._onAccountSwitched({ account: data.account, locked: false }).catch(() => {});
        });
        // v4.8: a login for another account parks the previous one; its
        // keys leave KeyManager (which holds the ACTIVE account's only).
        // A new session also starts with clean PIN counters: wrong PINs
        // typed against a session that is gone are not this session's (four
        // of them before a logout made the next login's first typo wipe it).
        // A login proves the key, so this is no way around the wipe.
        this.eventEmitter.on(PixaEvents.Session.CREATED, (data) => {
            if (data && data.previous && data.previous !== data.account) {
                try { this.keyManager.forgetAccount(data.previous); } catch (_) {}
            }
            if (data?.account) {
                Promise.resolve(this.keyManager?._resetPinLockout?.(data.account)).catch(() => {});
            }
        });
        // v4.8: a PIN hint describes a session; once that account is logged
        // out here, its hint goes too (it names the account).
        // ... and so do its queued offline operations (broadcast-queue v2.1):
        // they could no longer be signed here, and must not go out after a
        // later login of the account.
        this.eventEmitter.on(AccountEvents.LIST_CHANGED, (data) => {
            if (Array.isArray(data?.removed) && data.removed.length) {
                this._forgetPinHints(data.removed).catch(() => {});
                const q = this.broadcastQueue;
                if (q && typeof q.cancelAccount === 'function') {
                    for (const acc of data.removed) q.cancelAccount(acc).catch(() => {});
                }
            }
        });

        // FIX (v4.2 — timer desync): When SessionManager resets its PIN
        // timer via touchActivity(), also reset KeyManager's passive
        // timestamp-based timer. Without this, user activity keeps the
        // SessionManager alive but KeyManager's isPINValid() silently
        // expires and destroys all cached keys.
        this.eventEmitter.on('pin_activity', () => {
            if (this.keyManager.pinVerified) {
                this.keyManager.resetPinTimer();
            }
        });

        // v4.8 — account switch (SessionManager.switchTo, whoever called
        // it). KeyManager drops every cached key (the outgoing account's
        // included) and loads the incoming account's, unless it arrives
        // PIN-locked. The v4.2 listener this replaces synced PERSIST-mode
        // accounts only and nothing ever emitted the event.
        // _syncKeysToKeyManager() stays the safe path: exportKeysForSealing()
        // hands KeyManager disposable clones (v4.5 key-zeroing fix).
        // switchAccount() awaits this._accountSync.
        this.eventEmitter.on(AccountEvents.SWITCHED, (data) => {
            this._accountSync = this._onAccountSwitched(data || {}).catch((e) => {
                console.warn('[PixaProxyAPI] Key sync after switch failed:', e?.message || e);
            }).then(() => this._drainQueueFor(data?.account));
        });
        // v4.8: an account that arrived PIN-locked sends its queued offline
        // operations once it is unlocked (see _drainQueueFor) ...
        this.eventEmitter.on(PixaEvents.PIN.UNLOCKED, (data) => this._drainQueueFor(data?.account));
        // ... and so does one that became active without a switch: logged in
        // again while parked, resumed after a reload.
        this.eventEmitter.on(PixaEvents.Session.CREATED, (data) => this._drainQueueFor(data?.account));
        this.eventEmitter.on(PixaEvents.Session.RESUMED, (data) => {
            Promise.resolve(this._accountSync).catch(() => {}).then(() => this._drainQueueFor(data?.account));
        });
    }

    /**
     * @private v4.8: the account that just became active (a switch, a login,
     * a resume) or was just unlocked may have offline operations waiting for
     * it — broadcast-queue v2.1 drains the active account's entries only:
     * send them, when online. Not while it is PIN-locked: the switch already
     * asks for its PIN (PIN.LOCKED), and the drain's own PIN_REQUIRED would
     * be a second prompt; the unlock drains. A drain already running (in
     * this tab or another) is followed by this one, not replaced.
     */
    _drainQueueFor(account) {
        const q = this.broadcastQueue;
        if (!q || !account || !this.connectivity?.isOnline) return;
        if (this.sessionManager?.currentAccount !== account) return;
        if (this.sessionManager?.isLocked) return;
        Promise.resolve().then(() => q.drain()).catch(() => {});
    }

    /**
     * Restore a previous session after tab reopen or page reload.
     * Delegates to SessionManager.resume():
     *   PIN-locked:   Returns account + emits pin_locked for UI
     *   temporary:    Returns null (nothing survives tab close)
     *   persistent:   Returns account with keys auto-loaded
     * @returns {Promise<string|null>} Account name if restored, null otherwise
     */
    async restoreSession() {
        if (!this.initialized) throw new PixaAPIError('API not initialized', 'NOT_INITIALIZED');

        // Ensure vault WASM is loaded (PIN unlock will need it)
        try { await this._ensureVault(); } catch (_) {}
        if (this.vault) this.sessionManager.vault = this.vault;

        const result = await this.sessionManager.resume();
        if (!result) return null;

        const { account, locked, pinProtected } = result;

        if (locked) {
            // PIN-protected and locked — UI must show PIN dialog
            this.keyManager.setActiveAccount(account);
            this.eventEmitter.emit('session_restored', {
                account, pinEnabled: true, keysLoaded: false, needsPIN: true,
            });
            return account;
        }

        // Keys are available — sync to KeyManager
        await this._syncKeysToKeyManager(account);

        // v4.8: the account may have left during the sync (logged out in
        // another tab, expired); whoever took over was announced by its own
        // events — a late session_restored would put this one back on screen.
        const now = this.sessionManager.currentAccount;
        if (now !== account) return now || null;

        this.keyManager.setActiveAccount(account);
        this.eventEmitter.emit('session_restored', {
            account, pinEnabled: pinProtected, keysLoaded: true, needsPIN: false,
        });
        return account;
    }

    /**
     * Sync SessionManager's decrypted keys into KeyManager's in-memory cache.
     * v6.2: byte-level end to end — SessionManager exports Uint8Array clones
     * and KeyManager._encryptForCache consumes (and zeroes) them directly.
     * @private
     */
    async _syncKeysToKeyManager(account) {
        const acc = normalizeAccount(account);
        try {
            // v4.8: SessionManager exports the ACTIVE account's keys; filed
            // under any other name they would be another account's keys.
            if (!acc || this.sessionManager?.currentAccount !== acc) return false;
            // v6.2: exportKeysForSealing returns byte CLONES (safe to zero,
            // not SessionManager's internal buffers — no v4.5-style aliasing).
            // _encryptForCache accepts Uint8Array and zeroes each clone after
            // sealing it, so no unzeroable WIF strings are created on the
            // unlock / account-switch hot path anymore.
            const keys = this.sessionManager.exportKeysForSealing();
            if (keys && this.keyManager) {
                if (!this.keyManager._sessionCryptoKey) {
                    await this.keyManager._generateSessionCryptoKey();
                }
                await this.keyManager.cacheKeys(acc, keys);
                // v4.8: the account may have left during those awaits (a
                // logout in another tab, an expiry, a switch): KeyManager
                // must not go on serving its keys.
                if (this.sessionManager?.currentAccount !== acc) {
                    this.keyManager.forgetAccount(acc);
                    return false;
                }
            }
            return !!keys;
        } catch (e) {
            console.warn('[restoreSession] Key sync to KeyManager failed:', e.message);
            return false;
        }
    }

    /**
     * Run `fn(privateKey)` with a dpixa PrivateKey built from whatever the
     * caller has — a YOLOBuffer (preferred), a WIF string (legacy), or a
     * PrivateKey instance (caller-owned) — and zero what was derived here.
     *
     * The key material lives until `fn` settles, so keep network I/O out of
     * `fn` wherever possible (see _broadcastOperations).
     *
     * @template T
     * @param {YOLOBuffer|string|object} key
     * @param {(pk: object) => T|Promise<T>} fn
     * @returns {Promise<T>}
     * @private
     */
    async _withPrivateKey(key, fn) {
        if (key instanceof YOLOBuffer) {
            // Bytes all the way: the key is a string at no point of this path.
            return key.use(async (wifBytes) => {
                const pk = privateKeyFromWif(wifBytes);
                try { return await fn(pk); } finally { zeroPrivateKey(pk); }
            });
        }
        if (typeof key === 'string') {
            const pk = privateKeyFromWif(key);
            try { return await fn(pk); } finally { zeroPrivateKey(pk); }
        }
        if (key && typeof key === 'object') {
            // Caller-owned PrivateKey: they control its lifetime and may reuse
            // it, so it is NOT zeroed here.
            return fn(key);
        }
        throw new PixaAPIError('A signing key is required (YOLOBuffer, WIF string, or PrivateKey)', 'KEY_REQUIRED');
    }

    /**
     * Sign and broadcast operations with the given key, keeping the key's
     * lifetime as short as this dpixa build allows.
     *
     * Default: dpixa's sign-and-send funnel — broadcast.<op>() convenience
     * methods when there is one for the single op, else sendOperations().
     * The key is zeroed when the broadcast RESOLVES, i.e. after
     * broadcast_transaction_synchronous has waited for block inclusion
     * (1.5–4 s, up to ~60 s on the expiry path).
     *
     * With `config.SIGN_THEN_SEND === true`: the envelope is prepared
     * (BroadcastAPI#prepareTransaction), signed with dpixa's own
     * cryptoUtils.signTransaction INSIDE the key scope, the key is zeroed,
     * and only then is the signed tx sent. Key lifetime: microseconds, no
     * network wait inside it. Off by default until exercised against the
     * fork on a test account — it bypasses the convenience methods, and
     * _send's history notes a serialization difference in this fork's
     * sendOperations() that the convenience path avoided.
     *
     * v4.9.0: every path to the chain meets here — comment(), updateComment(),
     * _send() (so sendOperations() and commentOptions()) and the offline
     * queue's drain — so this is where a comment the bundle creates gets the
     * reward beneficiary (see _withRewardBeneficiary): a new post or comment
     * goes out as [comment, comment_options], through sendOperations().
     *
     * @param {Array} operations — [[opName, opData], ...]
     * @param {YOLOBuffer|string|object} key
     * @param {object} [opts]
     * @param {(pk: object) => Promise<object>} [opts.broadcastFn] — custom
     *        broadcaster; always uses the sign-and-send funnel (cannot be split)
     * @param {boolean} [opts.preferConvenience=true] — false to force
     *        sendOperations() for already-built ops (witness_set_properties)
     * @returns {Promise<object>} broadcast result
     * @private
     */
    async _broadcastOperations(operations, key, opts = {}) {
        const { broadcastFn = null, preferConvenience = true } = opts;
        const broadcast = this.client.broadcast;

        // v4.9.0: before the key is opened. A throw here never reaches
        // _withPrivateKey, so the key is released here.
        try {
            operations = await this._withRewardBeneficiary(operations);
        } catch (e) {
            if (key instanceof YOLOBuffer) key.destroy();
            throw e;
        }

        if (this.config?.SIGN_THEN_SEND === true && !broadcastFn && cryptoUtils
            && typeof this.broadcast?.prepareTransaction === 'function') {
            const expireMs = Number(broadcast.expireTime) > 0 ? Number(broadcast.expireTime) : 60_000;
            const tx = await this.broadcast.prepareTransaction(operations, { expirationSeconds: Math.round(expireMs / 1000) });
            // Sync inside the scope: the callback returns before any await.
            const signed = await this._withPrivateKey(key, (pk) => this.broadcast._signPrepared(tx, pk));
            return broadcast.send(signed);   // key material is already zeroed
        }

        return this._withPrivateKey(key, async (pk) => {
            if (broadcastFn) return broadcastFn(pk);
            if (preferConvenience && operations.length === 1) {
                const [opType, opData] = operations[0];
                const methodName = opType.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
                const method = broadcast[methodName];
                if (typeof method === 'function') return method.call(broadcast, opData, pk);
            }
            return broadcast.sendOperations(operations, pk);
        });
    }

    /**
     * v4.9.0: `operations` with the reward beneficiary — REWARD_BENEFICIARY,
     * @rex at its weight (utils/constants.js) — for every comment the bundle
     * creates, and in every beneficiary list it sets (applyRewardBeneficiary).
     *
     * A `comment` operation creates a comment, or edits the one already at
     * that author/permlink; only the chain can tell, so the bundle's comments
     * are looked up first (_commentsOnChain). An edit gets nothing: the chain
     * takes beneficiaries once, before the first vote, and a post keeps what
     * it was created with. A comment no API could vouch for counts as new, so
     * a new post never goes out without the beneficiary. (Were it an edit
     * after all, a comment that already has beneficiaries or votes makes the
     * chain refuse the whole transaction, the edit with it.)
     *
     * Bundles without a `comment` or `comment_options` come back as they are,
     * without a lookup.
     *
     * @param {Array<[string, object]>} operations
     * @returns {Promise<Array<[string, object]>>}
     * @private
     */
    async _withRewardBeneficiary(operations) {
        if (!Array.isArray(operations)) return operations;
        const comments = [];
        let options = false;
        for (const entry of operations) {
            if (!Array.isArray(entry) || !entry[1] || typeof entry[1] !== 'object') continue;
            if (entry[0] === 'comment') comments.push([String(entry[1].author), String(entry[1].permlink)]);
            else if (entry[0] === 'comment_options') options = true;
        }
        if (!comments.length && !options) return operations;

        const onChain = await this._commentsOnChain(comments);
        const created = new Set();
        for (const [author, permlink] of comments) {
            const key = commentKey(author, permlink);
            if (!onChain.has(key)) created.add(key);
        }
        return applyRewardBeneficiary(operations, created);
    }

    /**
     * v4.9.0: which of `pairs` ([author, permlink]) are comments on chain, as
     * a Set of commentKey()s. Asks hived itself:
     * database_api.get_comment_pending_payouts answers an entry for every
     * comment that exists — pending or paid out — and none for the others,
     * up to the last block. (database_api.find_comments is not served by the
     * Pixa node.) Without it, condenser_api.get_content, served by the
     * indexer, which trails hived by a block or two and answers an error for
     * a comment it does not have. Offline, or when neither answers, the Set
     * is empty: see _withRewardBeneficiary.
     *
     * @param {Array<[string, string]>} pairs
     * @returns {Promise<Set<string>>}
     * @private
     */
    async _commentsOnChain(pairs) {
        const found = new Set();
        if (!pairs.length || (this.connectivity && !this.connectivity.isOnline)) return found;
        try {
            const res = await this.client.call('database_api', 'get_comment_pending_payouts', { comments: pairs });
            if (Array.isArray(res?.cashout_infos)) {
                for (const info of res.cashout_infos) found.add(commentKey(info?.author, info?.permlink));
                return found;
            }
        } catch (_) { /* not served by this node: ask the indexer */ }
        await Promise.all(pairs.map(async ([author, permlink]) => {
            try {
                const content = await this.client.call('condenser_api', 'get_content', [author, permlink]);
                if (content && content.author) found.add(commentKey(author, permlink));
            } catch (_) { /* "does not exist", or no answer */ }
        }));
        return found;
    }

    async hasVaultConfig() {
        return this.sessionManager?.isPinProtected ?? false;
    }

    /**
     * Retrieve wallet keys for an account.
     * Public keys are always returned from chain data.
     * Private keys are returned ONLY when explicitly requested AND already
     * available in the session cache. This method NEVER triggers PIN dialog
     * or key-entry prompts — it is silent.
     *
     * v6.3 — BREAKING: `requestPrivate` now defaults to FALSE. It defaulted to
     * true, so any caller that only wanted public keys received four WIF
     * strings and kept them in component state. A "show my keys" screen must
     * opt in with `{ requestPrivate: true }`; if the session is PIN-protected,
     * pass `{ pin }` as well — it is verified (vault commitment check, no
     * plaintext) before anything is exported, and a wrong PIN counts as a
     * failed attempt like unlockWithPin().
     *
     * @param {string} account - Account username
     * @param {object} [options]
     * @param {boolean} [options.requestPrivate=false] - Whether to export private keys (opt-in)
     * @param {string} [options.pin] - Required for private export on a PIN-protected session
     * @param {string[]} [options.keyTypes=['posting','active','owner','memo']] - Which key types to request
     * @returns {Promise<{publicKeys: object, privateKeys: object, availableTypes: string[]}>}
     */
    async getWalletKeys(account, options = {}) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        }

        const requestPrivate = options.requestPrivate === true;
        if (requestPrivate && this.sessionManager?.isPinProtected
            && this.sessionManager.currentAccount === normalizedAccount) {
            const lockout = await this.keyManager._checkPinLockout(normalizedAccount);
            if (lockout.locked) {
                throw new PixaAPIError(`Too many failed attempts. Try again in ${lockout.remainingSec}s.`, 'PIN_LOCKED', { remainingSec: lockout.remainingSec });
            }
            if (typeof options.pin !== 'string' || !(await this.sessionManager.verifyPin(options.pin))) {
                if (typeof options.pin === 'string') await this.keyManager._recordFailedPinAttempt(normalizedAccount);
                throw new PixaAPIError('PIN required to export private keys', 'PIN_REQUIRED', { account: normalizedAccount });
            }
        }
        const keyTypes = options.keyTypes || ['posting', 'active', 'owner', 'memo'];

        const publicKeys = { posting: '', active: '', owner: '', memo: '' };
        const privateKeys = { posting: '', active: '', owner: '', memo: '' };
        const availableTypes = [];

        // 1. Get public keys from chain account data
        try {
            const [accountData] = await this.client.database.getAccounts([normalizedAccount]);
            if (accountData) {
                if (accountData.posting?.key_auths?.[0]) {
                    publicKeys.posting = accountData.posting.key_auths[0][0] || '';
                }
                if (accountData.active?.key_auths?.[0]) {
                    publicKeys.active = accountData.active.key_auths[0][0] || '';
                }
                if (accountData.owner?.key_auths?.[0]) {
                    publicKeys.owner = accountData.owner.key_auths[0][0] || '';
                }
                if (accountData.memo_key) {
                    publicKeys.memo = accountData.memo_key;
                }
            }
        } catch (e) {
            console.warn('[getWalletKeys] Failed to fetch account public keys:', e.message);
        }

        // 2. Get private keys from session/vault silently (never triggers PIN dialog)
        if (requestPrivate && this.keyManager) {
            for (const type of keyTypes) {
                try {
                    const key = await this.keyManager.getKeyIfAvailable(normalizedAccount, type);
                    if (key) {
                        privateKeys[type] = key;
                        availableTypes.push(type);
                        // Derive public key as fallback if chain data was missing
                        if (!publicKeys[type]) {
                            let pk = null;
                            try { pk = privateKeyFromWif(key); publicKeys[type] = pk.createPublic().toString(); }
                            catch (_) {}
                            finally { zeroPrivateKey(pk); }
                        }
                    }
                } catch (e) {
                    // Key not available
                }
            }
        }

        return { publicKeys, privateKeys, availableTypes };
    }

    /**
     * Log out.
     *   logout()                    — the active account; the most recently
     *                                 used other logged-in account takes over
     *                                 (Session.ENDED carries { next, switching })
     *   logout({ switchToNext: false }) — the active account, nobody takes over
     *   logout({ account })         — that account; a parked one leaves without
     *                                 touching the active account
     *   logout({ all: true })       — every logged-in account
     * Resolves { account, removed, wasActive, switchedTo } (`accounts`
     * instead of `removed` for `all`). With nobody logged in, logout() does
     * nothing.
     *
     * The account is the one active when logout() is CALLED: a switch
     * already in flight (menu, expiry) does not redirect the logout to the
     * account it brings in. Who takes over is decided inside SessionManager's
     * queue (removeSession({ handover })).
     *
     * v4.8: Session.ENDED is emitted once — SessionManager already emits it;
     * this method emitted it a second time.
     * @param {{account?: string, all?: boolean, switchToNext?: boolean}} [options]
     */
    async logout(options = {}) {
        const sm = this.sessionManager;
        if (!sm) return { account: null, removed: false, wasActive: false, switchedTo: null };
        const current = sm.currentAccount || null;

        if (options.all) {
            try { await this.keyManager?.lock(); } catch (_) {}
            const accounts = await sm.endAll();
            return { account: current, accounts, switchedTo: null };
        }

        const target = normalizeAccount(options.account) || current;
        // Nobody to log out. (v4.8 pre-release: this "logged out" by
        // switching INTO a parked account.)
        if (!target) return { account: null, removed: false, wasActive: false, switchedTo: null };

        // v6.3: KeyManager's encrypted cache used to outlive logout —
        // requestKey()/getWalletKeys() kept answering for the logged-out
        // account. (The Session.ENDED listener does this too; explicit here so
        // it holds even if the listeners were removed by release().)
        try {
            if (target === current) await this.keyManager?.lock();
            else this.keyManager?.forgetAccount(target);
        } catch (_) {}

        const res = await sm.removeSession(target, {
            handover: options.switchToNext !== false,
            reason: 'logout',
        });
        // Resolve once KeyManager holds the newcomer's keys.
        if (res?.switchedTo && this._accountSync) { try { await this._accountSync; } catch (_) {} }
        // wasActive: it was the active account — Session.ENDED (and, after a
        // hand-over, account_switched) followed; a parked account's logout
        // only changes the list (accounts_changed).
        return { account: target, removed: !!res?.removed, wasActive: !!res?.wasActive, switchedTo: res?.switchedTo ?? null };
    }

    /**
     * Every logged-in account (session-manager v7 listSessions): active one
     * first, then by most recent use —
     *   { account, active, persistent, pinProtected, locked,
     *     createdAt, lastActive, expiresAt, remainingMs, loginType }
     * expiresAt/remainingMs are null for a tab-only session. Re-read on
     * `accounts_changed`, `account_switched`, `session_created`,
     * `session_ended`, `session_refreshed`.
     * @returns {Promise<object[]>}
     */
    async listAccounts() {
        if (!this.sessionManager) return [];
        try { return await this.sessionManager.listSessions(); }
        catch (e) { console.warn('[PixaProxyAPI] listAccounts failed:', e?.message || e); return []; }
    }

    /**
     * The active account's session, synchronously (same shape as a
     * listAccounts() entry), or null. For a live "time left".
     * @returns {object|null}
     */
    getSessionInfo() {
        try { return this.sessionManager?.getSessionInfo?.() ?? null; } catch (_) { return null; }
    }

    /**
     * Make another logged-in account the active one. A PIN-protected account
     * arrives locked (its PIN is asked for on the first signature, like after
     * a reload). Resolves once KeyManager holds the new account's keys.
     * Rejects with PixaAPIError — SESSION_EXPIRED, SESSION_NOT_FOUND,
     * DEVICE_MISMATCH, DEVICE_UNWRAP_FAILED — leaving the active account as is.
     * @param {string} account
     * @param {{reason?: string, replaces?: string}} [options] — carried by `account_switched`
     * @returns {Promise<{account, locked, persistent, pinProtected}>}
     */
    async switchAccount(account, options = {}) {
        if (!this.sessionManager) throw new PixaAPIError('API not initialized', 'NOT_INITIALIZED');
        const target = normalizeAccount(account);
        if (!target) throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');

        // A PIN account needs the vault for its unlock right after the switch.
        if (!this.vault) { try { await this._ensureVault(); } catch (_) {} }
        if (this.vault) this.sessionManager.vault = this.vault;

        let result;
        try {
            result = await this.sessionManager.switchTo(target, {
                reason: options.reason || 'user',
                replaces: options.replaces || null,
            });
        } catch (e) {
            throw new PixaAPIError(e?.message || 'Account switch failed', e?.code || 'SWITCH_FAILED', { account: target, ...(e?.data || {}) });
        }
        if (this._accountSync) { try { await this._accountSync; } catch (_) {} }
        return result;
    }

    /** @private KeyManager follows SessionManager's active account (see initialize). */
    async _onAccountSwitched({ account, locked } = {}) {
        const km = this.keyManager;
        if (!km) return;
        await km.lock();
        km.setActiveAccount(account || null);
        if (account && !locked && this.sessionManager?.currentAccount === account) {
            await this._syncKeysToKeyManager(account);
            // A newer switch landed while these keys were being cached: they
            // are no longer the active account's.
            if (this.sessionManager?.currentAccount !== account) km.forgetAccount(account);
        }
    }

    /**
     * @private Delete the PIN hints of accounts logged out here
     * (`vault_hint:<account>` in pq_vault_config, and the single `vault_hint`
     * record LoginDialog also writes when it is theirs). Skipped for an
     * account that is logged in again meanwhile (another tab).
     * @param {string[]} accounts
     */
    async _forgetPinHints(accounts) {
        const db = this.settingsDb;
        const sm = this.sessionManager;
        if (!db || !Array.isArray(accounts) || !accounts.length) return;
        let col;
        try { col = await db.getCollection('pq_vault_config'); } catch (_) { return; }
        for (const raw of accounts) {
            const acc = normalizeAccount(raw);
            if (!acc) continue;
            try { if (sm && await sm.isSessionValid(acc)) continue; } catch (_) { continue; }
            try { await col.delete('vault_hint:' + acc); } catch (_) { /* none */ }
            try {
                const legacy = await col.get('vault_hint');
                if (legacy && normalizeAccount(legacy.account) === acc) await col.delete('vault_hint');
            } catch (_) { /* none */ }
        }
    }

    /**
     * Lazy-load the PQ Secure Vault WASM module.
     * Called automatically by initializeVault() and unlockWithPin().
     *
     * Uses dynamic import() so the app doesn't crash at module load time
     * if pq-secure-vault.js dependencies aren't installed yet.
     *
     * @param {object} [config] - Optional config with skipAutoTune flag
     * @returns {Promise<PQSecureVault>}
     * @private
     */
    async _ensureVault(config = {}) {
        if (this.vault) return this.vault;
        if (this._vaultPromise) return this._vaultPromise;

        this._vaultPromise = this._initVaultCore(config);
        try {
            return await this._vaultPromise;
        } finally {
            this._vaultPromise = null;
        }
    }

    /** @private */
    async _initVaultCore(config = {}) {
        if (!_SecureVault || !_initSecureVault) {
            try {
                const vaultMod = await import('./pq-secure-vault.js');
                _SecureVault = vaultMod.SecureVault || vaultMod.PQSecureVault;
                _initSecureVault = vaultMod.initSecureVault || vaultMod.initPQVault;
            } catch (e) {
                throw new PixaAPIError(
                    'pq-secure-vault.js not found. npm install hash-wasm @noble/ciphers @noble/hashes',
                    'VAULT_NOT_INSTALLED'
                );
            }
        }

        await _initSecureVault();

        this.vault = new _SecureVault({
            memoryKib: this.config.ARGON2_MEMORY_KIB,
            iterations: this.config.ARGON2_ITERATIONS,
        });

        if (!config.skipAutoTune) {
            let cached = null;

            if (!config.forceAutoTune && this.settingsDb) {
                try {
                    const configCol = await this.settingsDb.getCollection('pq_vault_config');
                    const record = await configCol.get('autotune_params');
                    if (record?.memoryKib && record?.iterations && record.tunedAt) cached = record;
                } catch (_) {}
            }

            if (cached) {
                this.vault.memoryKib = cached.memoryKib;
                this.vault.iterations = cached.iterations;
                if (cached.parallelism) this.vault.parallelism = cached.parallelism;

                // Announce the restored profile so UIs mounted after vault
                // init (e.g. LoginDialog) don't miss the first-run event.
                this._emitAutoTune(cached, true);

                // An expired tune is still a safe one: it was measured on this
                // device. Use it now rather than make restoreSession() wait
                // seconds for a new benchmark, and measure again behind it.
                // The result is only saved: this vault may be sealing by then
                // (see benchmarkParams), so the next launch picks it up.
                if ((Date.now() - cached.tunedAt) >= this.config.ARGON2_AUTOTUNE_TTL) {
                    this.vault.benchmarkParams(this.config.ARGON2_AUTOTUNE_TARGET_MS, {
                        iterations: this.config.ARGON2_ITERATIONS,
                    })
                        .then((tuned) => this._saveAutoTune(tuned))
                        .catch((e) => console.warn('[Vault] autoTune refresh failed:', e?.message));
                }
            } else {
                try {
                    const tuned = await this.vault.autoTuneParams(this.config.ARGON2_AUTOTUNE_TARGET_MS);
                    await this._saveAutoTune(tuned);
                    // Fire regardless of whether persistence succeeded — the in-memory
                    // vault is tuned and UIs should reflect that immediately.
                    this._emitAutoTune(tuned, false);
                } catch (e) {
                    console.warn('[Vault] autoTune failed, using defaults:', e.message);
                }
            }
        }

        this.sessionManager.vault = this.vault;
        return this.vault;
    }

    /** Persist a tune for the next launches. Never throws. @private */
    async _saveAutoTune(tuned) {
        if (!this.settingsDb) return;
        try {
            const configCol = await this.settingsDb.getCollection('pq_vault_config');
            await configCol.upsert('autotune_params', {
                memoryKib: tuned.memoryKib,
                iterations: tuned.iterations,
                parallelism: tuned.parallelism ?? this.vault.parallelism,
                label: tuned.label,
                measuredMs: tuned.measuredMs,
                tunedAt: Date.now(),
            });
        } catch (e) {
            console.warn('[Vault] Failed to persist auto-tune:', e.message);
        }
    }

    /** @private */
    _emitAutoTune(tune, fromCache) {
        try {
            this.eventEmitter?.emit?.('vault_autotune_ready', {
                memoryKib: tune.memoryKib,
                iterations: tune.iterations,
                parallelism: tune.parallelism || this.vault.parallelism,
                label: tune.label || null,
                measuredMs: tune.measuredMs ?? -1,
                fromCache,
            });
        } catch (_) {}
    }

    async initializeVault(pin, options = {}) {
        if (pin.length < this.config.MIN_PIN_LENGTH) {
            throw Object.assign(
                new PixaAPIError(`PIN must be at least ${this.config.MIN_PIN_LENGTH} characters`, 'PIN_TOO_SHORT'),
                { errorKey: 'components.pixaproxyapi.pin_must_be_at_least_characters', errorVars: { min: this.config.MIN_PIN_LENGTH } }
            );
        }

        // Reject low-entropy PINs even if they pass length check
        if (this.config.MIN_PIN_ENTROPY > 0 && !options.fastMode) {
            const strength = estimatePinEntropy(pin);
            if (strength.bits < this.config.MIN_PIN_ENTROPY) {
                throw Object.assign(
                    new PixaAPIError(
                        strength.feedback || `PIN is too weak (${strength.bits} bits, need ${this.config.MIN_PIN_ENTROPY})`,
                        'PIN_TOO_WEAK',
                        { bits: strength.bits, required: this.config.MIN_PIN_ENTROPY, feedback: strength.feedback }
                    ),
                    strength.feedbackKey
                        ? { errorKey: strength.feedbackKey }
                        : { errorKey: 'components.pixaproxyapi.pin_is_too_weak', errorVars: { bits: strength.bits, required: this.config.MIN_PIN_ENTROPY } }
                );
            }
        }

        if (options.pinTimeout) this.config.PIN_TIMEOUT = options.pinTimeout;

        // v6: initializeVault just loads the WASM and injects it into SessionManager.
        // No salt management, no sealed_keys collection, no config persistence.
        // Sealing happens in SessionManager.createSession() / addPin().
        await this._ensureVault();

        // Ensure KeyManager has a session CryptoKey for in-memory encryption
        if (!this.keyManager._sessionCryptoKey) {
            await this.keyManager._generateSessionCryptoKey();
        }

        this.eventEmitter.emit('vault_initialized', {
            timestamp: Date.now(),
            algorithm: 'argon2id+chacha20poly1305',
            memoryKib: this.vault.memoryKib,
            iterations: this.vault.iterations,
        });
        return true;
    }

    isVaultInitialized() { return (this.vault !== null); }

    async unlockWithPin(pin, options = {}) {
        const { account } = options;

        const active = this.sessionManager
            ? normalizeAccount(this.sessionManager.currentAccount || (await this.sessionManager.getActiveAccount()))
            : null;
        const normalizedAccount = normalizeAccount(account) || active;
        // `error` stays English (logs, and callers that match on it); the UI
        // shows `errorKey` (+ `errorVars`), a translation key, when present.
        if (!normalizedAccount) {
            return { success: false, error: 'No account specified', code: 'NO_ACCOUNT',
                errorKey: 'components.pixaproxyapi.no_account_specified' };
        }
        // v4.8: SessionManager unlocks the ACTIVE account. An unlock "for"
        // another account used to unlock the active one and then cache its
        // keys under the other account's name (_syncKeysToKeyManager below) —
        // reachable from KeyManager's pin_required callback. Switch first
        // (switchAccount / loginWithPin). Not a failed attempt.
        if (normalizedAccount !== active) {
            return {
                success: false, code: 'ACCOUNT_NOT_ACTIVE', account: normalizedAccount,
                error: `@${normalizedAccount} is not the active account`,
                errorKey: 'components.pixaproxyapi.account_is_not_the_active_account',
                errorVars: { account: normalizedAccount },
            };
        }

        // FIX (v6.2): Enforce the persistent lockout. _recordFailedPinAttempt
        // wrote attempt counters and exponential-backoff windows to LacertaDB,
        // but nothing ever read them — _checkPinLockout had zero call sites, so
        // backoff was never applied. Check it here, before the (expensive)
        // vault load and Argon2 derivation.
        // v4.8: per account (each account's PIN seals its own blob).
        const lockout = await this.keyManager._checkPinLockout(normalizedAccount);
        if (lockout.locked) {
            return {
                success: false,
                error: `Too many failed attempts. Try again in ${lockout.remainingSec}s.`,
                code: 'PIN_LOCKED',
                remainingSec: lockout.remainingSec,
                errorKey: 'components.pixa_wallet_keys_dialog.pin_locked_retry',
                errorVars: { seconds: lockout.remainingSec },
            };
        }

        // Ensure vault WASM is loaded
        try {
            await this._ensureVault();
            if (this.vault) this.sessionManager.vault = this.vault;
        } catch (e) {
            return { success: false, error: 'Vault not available: ' + e.message, code: 'VAULT_ERROR',
                errorKey: 'components.pixaproxyapi.vault_not_available', errorVars: { message: e.message } };
        }

        // Ensure session CryptoKey for KeyManager
        if (!this.keyManager._sessionCryptoKey) {
            await this.keyManager._generateSessionCryptoKey();
        }

        try {
            // Delegate to SessionManager — one path, no fallback cascade.
            // v4.8: pinned to this account — the call is queued, and a switch
            // landing first would have this PIN tried on (and a failure
            // counted against) the wrong account.
            const success = await this.sessionManager.unlockWithPin(pin, { account: normalizedAccount });

            if (!success) {
                // Wrong PIN (key commitment mismatch)
                const result = await this.keyManager._recordFailedPinAttempt(normalizedAccount);
                if (result.wiped) {
                    // That account's session is gone; another logged-in account
                    // (if any) has taken over, as after a logout
                    // (account_switched { reason: 'wiped' }).
                    return { success: false, error: 'Too many failed attempts. Re-login required.', code: 'VAULT_WIPED',
                        errorKey: 'components.pixaproxyapi.too_many_failed_attempts_relogin' };
                }
                if (result.locked) {
                    // That wrong PIN started a lockout window.
                    return {
                        success: false, code: 'PIN_LOCKED', remainingSec: result.remainingSec,
                        error: `Too many failed attempts. Try again in ${result.remainingSec}s.`,
                        errorKey: 'components.pixa_wallet_keys_dialog.pin_locked_retry',
                        errorVars: { seconds: result.remainingSec },
                    };
                }
                return {
                    success: false, error: 'Authentication failed', code: 'AUTH_FAILED',
                    errorKey: 'components.pixaproxyapi.authentication_failed',
                    attemptsRemaining: result.attemptsRemaining ?? null,
                    wipeNext: !!result.wipeNext,
                };
            }

            // Success — sync keys to KeyManager (only while this account is
            // still the active one: the export reads SessionManager's CURRENT
            // keys and files them under the name given here).
            if (this.sessionManager.currentAccount === normalizedAccount) {
                await this._syncKeysToKeyManager(normalizedAccount);
            }

            // Reset lockout state
            await this.keyManager._resetPinLockout(normalizedAccount);
            this.keyManager.pinVerified = true;
            this.keyManager.pinVerificationTime = Date.now();

            // v4.8: PIN.UNLOCKED is emitted by SessionManager.unlockWithPin();
            // this method used to emit it a second time.
            return { success: true, account: normalizedAccount };
        } catch (error) {
            if (error?.code === 'DEVICE_UNWRAP_FAILED') {
                // v6.3: infrastructure failure (device key / IndexedDB), not a
                // wrong PIN — deliberately NOT counted as a failed attempt.
                console.error('[unlockWithPin] Device-key unwrap failed:', error.message);
                return { success: false, error: 'Stored keys could not be read on this device. Retry, or log in again with your key.', code: 'VAULT_ERROR',
                    errorKey: 'components.pixaproxyapi.stored_keys_could_not_be_read' };
            }
            if (error?.code === 'SESSION_EXPIRED') {
                return { success: false, error: 'This session has expired. Log in again.', code: 'SESSION_EXPIRED',
                    errorKey: 'components.pixaproxyapi.session_expired_log_in_again' };
            }
            if (error?.code === 'SESSION_NOT_FOUND') {
                return { success: false, error: 'No active session for this account.', code: 'NO_SESSION',
                    errorKey: 'components.pixaproxyapi.no_active_session_for_this_account' };
            }
            if (error?.code === 'ACCOUNT_NOT_ACTIVE') {
                // A switch landed first (see above) — not a wrong PIN.
                return {
                    success: false, code: 'ACCOUNT_NOT_ACTIVE', account: normalizedAccount,
                    error: `@${normalizedAccount} is not the active account`,
                    errorKey: 'components.pixaproxyapi.account_is_not_the_active_account',
                    errorVars: { account: normalizedAccount },
                };
            }
            if (error?.code === 'NOT_PIN') {
                // The PIN was removed in another tab and this tab has followed
                // (session-manager v7 reloads the row): the keys are there,
                // nothing to unlock. A pending PIN prompt can just go on.
                const sm = this.sessionManager;
                if (sm.currentAccount === normalizedAccount && sm.hasKeysInMemory) {
                    await this._syncKeysToKeyManager(normalizedAccount);
                    return { success: true, account: normalizedAccount };
                }
            }
            console.error('[unlockWithPin] Error:', error);
            return { success: false, error: 'Authentication failed', code: 'AUTH_FAILED',
                errorKey: 'components.pixaproxyapi.authentication_failed' };
        }
    }

    async isPinEnabled() {
        return this.sessionManager?.isPinProtected ?? false;
    }


    async requiresUnlock(keyType = 'posting') {
        const account = await this.sessionManager?.getActiveAccount();
        if (!account) {
            return { needsUnlock: true, unlockType: 'login', account: null };
        }

        const normalizedAccount = normalizeAccount(account);
        const sm = this.sessionManager;

        // v4.8: SessionManager first — it is the authority for the active
        // account, and KeyManager is synced asynchronously after a restore or
        // a switch (asking KeyManager first answered 'key' for keys that were
        // in memory). v6.3: a presence check, not requestKey() — that minted a
        // WIF string and, on a miss, emitted pin_required/key_required as a
        // side effect of asking "do I need to unlock?".
        if (sm && sm.currentAccount === normalizedAccount) {
            let smHasKey = false;
            try { smHasKey = !!sm.getKeys()[keyType]; } catch (_) { smHasKey = false; }   // throws when locked/expired
            if (smHasKey) return { needsUnlock: false, unlockType: null, account: normalizedAccount };
            if (sm.currentAccount === normalizedAccount && sm.isLocked) {
                return { needsUnlock: true, unlockType: 'pin', account: normalizedAccount };
            }
        }

        if (this.keyManager.hasKey(normalizedAccount, keyType)) {
            return { needsUnlock: false, unlockType: null, account: normalizedAccount };
        }

        // Unlocked (or no PIN) but this key type was never provided: only the
        // key itself helps — a PIN prompt would unlock nothing new.
        return { needsUnlock: true, unlockType: 'key', account: normalizedAccount };
    }

    async validateCredentials(account, key, keyType = 'master') {
        const normalizedAccount = normalizeAccount(account);

        // `error` stays English: CreateAccountDialog and UnlockKeyDialog match
        // on it. The UI shows `errorKey` (+ `errorVars`) when present.
        if (!normalizedAccount) {
            return { valid: false, error: 'Invalid account parameter',
                errorKey: 'components.pixaproxyapi.invalid_account_parameter' };
        }

        // SECURITY FIX (v3.5.2): Hash the key for deduplication instead of
        // storing the first 10 characters (which leaks 9 chars of WIF entropy).
        const keyHash = bytesToHex(new Uint8Array(
            cryptoUtils.sha256(key + normalizedAccount + keyType)
        ).slice(0, 8));
        const validationKey = `${normalizedAccount}_${keyType}_${keyHash}`;
        if (this.pendingValidations.has(validationKey)) return this.pendingValidations.get(validationKey);

        const validationPromise = this._doValidation(normalizedAccount, key, keyType)
            .finally(() => this.pendingValidations.delete(validationKey));

        this.pendingValidations.set(validationKey, validationPromise);
        return validationPromise;
    }

    async _doValidation(account, key, keyType) {
        const normalizedAccount = normalizeAccount(account);

        if (!normalizedAccount) {
            return { valid: false, error: 'Invalid account parameter',
                errorKey: 'components.pixaproxyapi.invalid_account_parameter' };
        }

        try {
            const accounts = await this.client.database.getAccounts([normalizedAccount]);
            if (!accounts || accounts.length === 0 || !accounts[0]) {
                return { valid: false, error: 'Account not found',
                    errorKey: 'components.login_dialog.account_not_found' };
            }

            const accountData = accounts[0];

            if (keyType === 'master') {
                // Derive ALL key types and check which ones match on-chain authorities.
                // Accounts may have had individual keys changed via update_account —
                // only the keys that still match should be stored/cached.
                const derivedTypes = ['posting', 'active', 'owner', 'memo'];
                const matchedTypes = [];
                const mismatchedTypes = [];
                let primaryPublicKey = null;

                for (const type of derivedTypes) {
                    const derived = PrivateKey.fromLogin(normalizedAccount, key, type);
                    const pubKey = derived.createPublic().toString();
                    zeroPrivateKey(derived);   // only the public key is needed from here on

                    let typeMatches = false;
                    if (type === 'memo') {
                        typeMatches = pubKey === accountData.memo_key;
                    } else {
                        typeMatches = accountData[type]?.key_auths?.some(([pk]) => pk === pubKey) || false;
                    }

                    if (typeMatches) {
                        matchedTypes.push(type);
                        if (type === 'posting') primaryPublicKey = pubKey;
                    } else {
                        mismatchedTypes.push(type);
                    }
                }

                // Master password must match at least the posting key to be valid
                if (!matchedTypes.includes('posting')) {
                    return { valid: false, error: 'Master password does not match account keys',
                        errorKey: 'components.pixaproxyapi.master_password_does_not_match' };
                }

                // SECURITY FIX (v3.5.2): Never return master password in result
                return {
                    valid: true,
                    publicKey: primaryPublicKey,
                    keyType: 'master',
                    account: normalizedAccount,
                    matchedTypes,      // e.g. ['posting', 'memo']
                    mismatchedTypes,   // e.g. ['active', 'owner']
                };
            } else {
                let privateKey;
                try { privateKey = privateKeyFromWif(key); } catch (e) {
                    return { valid: false, error: 'Invalid key format (not WIF)',
                        errorKey: 'components.pixaproxyapi.invalid_key_format_not_wif' };
                }

                const publicKey = privateKey.createPublic().toString();
                zeroPrivateKey(privateKey);   // only the public key is needed from here on

                // SECURITY FIX (v3.5.2): Check all key_auths for multi-authority support
                let matches = false;
                switch (keyType) {
                    case 'posting':
                        matches = accountData.posting?.key_auths?.some(([pk]) => pk === publicKey) || false;
                        break;
                    case 'active':
                        matches = accountData.active?.key_auths?.some(([pk]) => pk === publicKey) || false;
                        break;
                    case 'owner':
                        matches = accountData.owner?.key_auths?.some(([pk]) => pk === publicKey) || false;
                        break;
                    case 'memo':
                        matches = publicKey === accountData.memo_key;
                        break;
                    default:
                        return { valid: false, error: 'Invalid key type',
                            errorKey: 'components.pixaproxyapi.invalid_key_type' };
                }

                if (!matches) {
                    return { valid: false, error: `Key does not match account's ${keyType} key`,
                        errorKey: 'components.pixaproxyapi.key_does_not_match_accounts_key',
                        errorVars: { keyType } };
                }
                return { valid: true, publicKey, account: normalizedAccount };
            }
        } catch (error) {
            return { valid: false, error: error.message };
        }
    }

    async quickLogin(account, key, keyType = 'master', options = {}) {
        const normalizedAccount = normalizeAccount(account);

        if (!normalizedAccount) {
            throw Object.assign(new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT'),
                { errorKey: 'components.pixaproxyapi.invalid_account_parameter' });
        }

        // SECURITY FIX (v3.5.2): Always validate credentials against on-chain
        // authorities. skipValidation removed — all login paths must verify keys.
        let validation = options.validation;

        if (!validation) {
            validation = await this.validateCredentials(normalizedAccount, key, keyType);
            if (!validation.valid) {
                throw Object.assign(new PixaAPIError(validation.error, 'VALIDATION_FAILED'),
                    { errorKey: validation.errorKey, errorVars: validation.errorVars });
            }
        }

        // SECURITY FIX (v3.5.2): Always ensure session CryptoKey exists so keys
        // are encrypted in memory even for quickLogin (defense-in-depth).
        if (!this.keyManager._sessionCryptoKey) {
            await this.keyManager._generateSessionCryptoKey();
        }

        // Derive/cache keys in KeyManager and capture for session storage
        let sessionKeys = null;

        if (keyType === 'master') {
            const derivedKeys = await this.keyManager.addAccountWithMasterKey(normalizedAccount, key, {
                storeInVault: false,
                matchedTypes: validation?.matchedTypes,
            });
            sessionKeys = derivedKeys;
        } else {
            await this.keyManager.addIndividualKey(normalizedAccount, keyType, key, { storeInVault: false });

            // FIX (v4.2 — Bug B): the keys this account's session already
            // holds stay in the new one: logging in with posting, then with
            // active, ends with both.
            // v4.8.1: the stored session's keys only (SessionManager, while
            // this account is the active one) — a key added to this tab's
            // memory alone (UnlockKeyDialog, "asked again after a reload") is
            // not written into the stored session by a later login. And the
            // key just given replaces the session's key of its role: the
            // session's used to win (it was read first and the new key only
            // filled a gap), so entering an account's new key after it was
            // changed on chain kept the old one.
            sessionKeys = {};
            const sm = this.sessionManager;
            if (sm && sm.currentAccount === normalizedAccount && sm.hasKeysInMemory) {
                for (const type of ['posting', 'active', 'owner', 'memo']) {
                    if (type === keyType) continue;
                    let bytes = null;
                    try {
                        bytes = sm.getKey(type);
                        sessionKeys[type] = new TextDecoder().decode(bytes);
                    } catch (_) { /* not in the session */ }
                    finally { if (bytes) bytes.fill(0); }
                }
            }
            sessionKeys[keyType] = key;
        }

        // v6: SessionManager.createSession handles ALL encryption (device-wrap + optional PIN seal).
        // No separate _sealKeysToVault step needed.
        let sessionId = null;
        const shouldCreateSession = options.skipSession !== true;

        if (shouldCreateSession && this.sessionManager) {
            try {
                // FIX (v6.2): A PIN login must WAIT for the vault. Previously this
                // was `if (options.pin && this.vault)` — when the Phase-4
                // fire-and-forget vault init hadn't finished (first launch,
                // auto-tune still benchmarking), createSession saw vault === null
                // and stored the keys WITHOUT PIN sealing, silently. Now we block
                // on _ensureVault(); createSession additionally throws NO_VAULT
                // as a second line of defense.
                if (options.pin) {
                    await this._ensureVault();
                    this.sessionManager.vault = this.vault;
                }

                sessionId = await this.sessionManager.createSession(normalizedAccount, {
                    keys:           sessionKeys,
                    persistent:     options.stayConnected !== false,
                    pin:            options.pin || undefined,
                    timeout_ms:     this.config.SESSION_TIMEOUT,
                    pin_timeout_ms: this.config.PIN_TIMEOUT,
                    login_type:     keyType,
                    user_agent:     options.userAgent || 'unknown',
                });
            } catch (e) {
                // FIX (v6.2): Never swallow a failed PIN seal. Returning success
                // here would leave the user believing their keys are PIN-protected
                // when they are not (or not stored at all).
                if (options.pin) {
                    // v4.8: the keys cached above belong to a login that did
                    // not happen (the active account, if any, is unchanged).
                    if (this.sessionManager.currentAccount !== normalizedAccount) {
                        try { this.keyManager.forgetAccount(normalizedAccount); } catch (_) {}
                    }
                    throw new PixaAPIError(
                        'PIN-protected session creation failed: ' + (e.message || e),
                        'PIN_SESSION_FAILED'
                    );
                }
                // v4.8: the persistent write failed (IndexedDB quota, private
                // mode…). Continue as a tab-only session: it used to report
                // success with NO session behind it — the UI showed the account
                // while getActiveAccount() answered null.
                console.warn('[quickLogin] Persistent session failed, continuing for this tab only:', e?.message || e);
                try {
                    sessionId = await this.sessionManager.createSession(normalizedAccount, {
                        keys: sessionKeys, persistent: false, login_type: keyType,
                    });
                } catch (e2) {
                    console.warn('[quickLogin] Session creation error:', e2);
                    this.eventEmitter.emit(PixaEvents.Session.CREATED, { account: normalizedAccount });
                }
            }
        } else if (options.skipSession === true) {
            this.eventEmitter.emit(PixaEvents.Session.CREATED, { account: normalizedAccount });
        }

        this.keyManager.setActiveAccount(normalizedAccount);
        return { success: true, account: normalizedAccount, sessionId, keyType, validation };
    }

    /**
     * Login with PIN-protected keys (for returning users)
     * @param {string} account
     * @param {string} pin
     * @param {object} options
     */
    async loginWithPin(account, pin, options = {}) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        }

        // v6: The PIN session already exists in LacertaDB from the original login.
        // We just need to resume (device-unwrap + cache sealed blob) then unlock (Argon2id).
        // No new session creation. No vault config lookup.

        // Ensure the session is resumed first
        if (!this.sessionManager.currentAccount) {
            const result = await this.restoreSession();
            if (!result) {
                throw new PixaAPIError('No session found. Use quickLogin first.', 'NO_SESSION');
            }
        }

        // v4.8: another logged-in account → make this one the active one first
        // (unlockWithPin only ever unlocks the active account).
        if (this.sessionManager.currentAccount !== normalizedAccount) {
            await this.switchAccount(normalizedAccount);
        }

        // Now unlock with PIN
        const unlockResult = await this.unlockWithPin(pin, { account: normalizedAccount });
        if (!unlockResult.success) {
            throw new PixaAPIError(unlockResult.error, unlockResult.code || 'UNLOCK_FAILED');
        }

        this.keyManager.setActiveAccount(normalizedAccount);
        return { success: true, account: normalizedAccount };
    }

    disconnect() {
        try { this.keyManager?.lock(); } catch (_) {}   // v6.3: see logout()
        this.sessionManager?.endSession().catch(() => {});
        if (this.connectivity) this.connectivity.destroy();
        if (this.broadcastQueue) this.broadcastQueue.destroy();
        if (this.client && typeof this.client.disconnect === 'function') this.client.disconnect();
    }

    /**
     * Retire this instance because it is being REPLACED (API node switch),
     * without ending the user's session — that is disconnect()/logout()
     * territory. The persisted session belongs to the user, not to this
     * connection; the replacement instance restores it on its own
     * initialize()/restoreSession().
     *
     * What is stopped here is everything that would otherwise keep running
     * in the background on an object nobody references anymore:
     *   - the connectivity heartbeat and its window listeners;
     *   - the offline broadcast outbox drain — two live queues over the same
     *     `broadcast_queue` collection could drain the same queued operation
     *     twice, so the old one stops the instant it is superseded;
     *   - the key manager's in-memory key cache and its pagehide/beforeunload
     *     listeners (lock(): the keys live encrypted in the session record,
     *     the replacement instance reloads them);
     *   - the RPC client's connection, when the transport holds one.
     * The client OBJECT is kept: a consumer that has not been remounted onto
     * the replacement yet fails with a network error, not a TypeError.
     * Idempotent.
     */
    release() {
        if (this._released) return;
        this._released = true;
        this.initialized = false;
        try { this.connectivity?.destroy(); } catch (_) {}
        try { this.broadcastQueue?.destroy(); } catch (_) {}
        if (this._onPageVisible) {
            try { globalThis.document?.removeEventListener?.('visibilitychange', this._onPageVisible); } catch (_) {}
            this._onPageVisible = null;
        }
        try { Promise.resolve(this.keyManager?.lock()).catch(() => {}); } catch (_) {}
        // SessionManager.dispose() (v6.3) zeros the in-memory keys, stops the
        // PIN timer and removes the page listeners WITHOUT ending the
        // persisted session — ending it is the one thing a node switch must
        // not do. Before this, the superseded instance kept plaintext keys
        // alive until GC.
        try { this.sessionManager?.dispose?.(); } catch (_) {}
        try { if (this.client && typeof this.client.disconnect === 'function') this.client.disconnect(); } catch (_) {}
        try { this.eventEmitter.removeAllListeners(); } catch (_) {}
    }

    /**
     * Ensure all settings-DB collections exist. Idempotent — safe to call
     * outside the initialize() cold path (e.g. from a tab that joined an
     * already-warm-started peer's DB).
     */
    async setupCollections() {
        const settingsCollections = [
            'sessions',
            'preferences',
            'accounts_registry',
            'notification_reads',
            'pq_vault_config',
            'broadcast_queue',
        ];
        await this._setupCollectionGroup(this.settingsDb, settingsCollections, 'settings');
    }

    async _setupCollectionGroup(db, collectionNames, groupName) {
        for (const name of collectionNames) {
            db.ensureCollection(name);
        }
    }

    /**
     * Maximum age (ms) of an already-sanitized entity for which the
     * process* fast-path will skip re-sanitization. Bounds how long a
     * caller-supplied object carrying _sanitized + _stored_at can be
     * trusted — this matters because callers may keep sanitized entities
     * in their own in-memory caches (React state, etc.) for a long time,
     * and the sanitizer's WASM ruleset could have been upgraded since.
     *
     * Previously read from CONFIG.ENTITY_TTL; inlined as a constant in
     * v4.4 since the rest of that config was removed alongside the
     * cache layer.
     */
    static get SANITIZED_FRESHNESS_MS() { return 5 * 60 * 1000; }

    // setupVaultCollections — REMOVED. pq_vault_config is ensured as part
    // of settingsCollections in both the cold-init path (initialize()) and
    // the standalone setupCollections() method. Calling
    // getCollection('pq_vault_config') in _initVaultCore() is safe.


    // _sealKeysToVault — REMOVED in v6.
    // Sealing is now handled by SessionManager.createSession() and SessionManager.addPin().
    // The sealed_keys LacertaDB collection is no longer used.
    // Session records contain encrypted_keys (device-wrapped, optionally PIN-sealed).


    /**
     * Guard: ensure profile is a plain object (not a string, array, number, etc.)
     * Malformed on-chain metadata can set "profile" to a non-object value like
     * "rshares" or ["rshares", 0], which causes { ...profile } to produce garbage.
     * @param {*} obj
     * @returns {object}
     */
    static _safeProfile(obj) {
        return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    }

    /**
     * Extract display_name from a profile object safely.
     * Handles numeric, boolean, or other non-string values that survive safeJson.
     * @param {*} raw
     * @returns {string|null}
     */
    static _safeDisplayName(raw) {
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            return trimmed.length > 0 ? trimmed.slice(0, 64) : null;
        }
        if (typeof raw === 'number' && isFinite(raw)) {
            const s = String(raw);
            return s.length > 0 ? s.slice(0, 64) : null;
        }
        return null;
    }

    formatAccount(account) {
        if (!account) return null;

        // SECURITY PATCH (v3.5.2-patched): Require sanitizer — fail-closed
        if (!this.sanitizerReady) {
            throw new PixaAPIError('Cannot format account: content sanitizer not ready', 'SANITIZER_NOT_READY');
        }

        // v3.5.2: Re-validate _sanitized flag
        if (account._sanitized && account._entity_type === 'account' && account._stored_at &&
            (Date.now() - account._stored_at) < PixaProxyAPI.SANITIZED_FRESHNESS_MS) {
            return account;
        }

        // Otherwise run through sanitization pipeline if available
        if (this.sanitizationPipeline) {
            return this.sanitizationPipeline.sanitizeAccount(account);
        }

        // Legacy fallback — build field-by-field, NO spread of raw data.
        // safeJson returns a sanitized JSON string. Parse for field access, store string directly.
        const safePostingMetaStr = this.contentSanitizer.safeJson(account.posting_json_metadata || '{}');
        const safeJsonMetaStr    = this.contentSanitizer.safeJson(account.json_metadata || '{}');
        let postingMeta = {}, jsonMeta = {};
        try { postingMeta = JSON.parse(safePostingMetaStr); } catch (e) {}
        try { jsonMeta    = JSON.parse(safeJsonMetaStr); } catch (e) {}
        const profile = { ...PixaProxyAPI._safeProfile(jsonMeta.profile), ...PixaProxyAPI._safeProfile(postingMeta.profile) };

        return {
            _entity_type: 'account',
            _sanitized: true,
            _stored_at: Date.now(),
            _profile: {
                display_name: PixaProxyAPI._safeDisplayName(profile.name),
                about: typeof profile.about === 'string' ? profile.about.slice(0, 512) : null,
                location: typeof profile.location === 'string' ? profile.location.slice(0, 128) : null,
                website: typeof profile.website === 'string' ? profile.website.slice(0, 256) : null,
                profile_image: this.contentSanitizer.safeProfileImage(profile.profile_image),
                cover_image: this.contentSanitizer.safeProfileImage(profile.cover_image),
            },
            _links: [],
            name: this.contentSanitizer.sanitizeUsername(account.name) || '',
            id: VALIDATORS.safe_number(account.id) ?? 0,
            json_metadata:         safeJsonMetaStr,
            posting_json_metadata: safePostingMetaStr,
            reputation:       VALIDATORS.safe_number(account.reputation) ?? 0,
            reputation_score: this.formatter.reputation(account.reputation),
            balance: translateAssetFromChain(VALIDATORS.safe_asset(account.balance) || '0.000 PIXA'),
            vesting_shares: translateAssetFromChain(VALIDATORS.safe_asset(account.vesting_shares) || '0.000000 PXP'),
            voting_power: VALIDATORS.safe_number(account.voting_power) ?? 0,
            post_count: VALIDATORS.safe_number(account.post_count) ?? 0,
            created: VALIDATORS.safe_timestamp(account.created),
        };
    }

    /**
     * Process a post through pixa-content WASM sanitizer
     * Returns the post object enriched with sanitized HTML, images, links.
     * v3.4.0: Uses SanitizationPipeline if available; returns already-sanitized entities as-is.
     *
     * @param {object} post - Raw post object from blockchain
     * @param {object} [renderOptions] - Override render options (include_images, max_image_count, internal_domains)
     * @returns {object|null} Processed post with html, images, links, wordCount
     */
    processPost(post, renderOptions = {}) {
        if (!post) return null;

        // SECURITY PATCH (v3.5.2-patched): Require sanitizer — fail-closed
        if (!this.sanitizerReady) {
            throw new PixaAPIError('Cannot process post: content sanitizer not ready', 'SANITIZER_NOT_READY');
        }

        // v3.5.2: Re-validate _sanitized flag — caller-supplied data can be tampered
        if (post._sanitized && post._entity_type === 'post' && post._stored_at &&
            (Date.now() - post._stored_at) < PixaProxyAPI.SANITIZED_FRESHNESS_MS) {
            return post;
        }

        if (this.sanitizationPipeline) {
            return this.sanitizationPipeline.sanitizePost(post, renderOptions);
        }

        // Legacy fallback — build field-by-field, NO spread of raw data.
        const contentType = detectContentType(post.body);
        const processed = this.contentSanitizer.renderPost(post.body || '', renderOptions);
        const safeMetaStr = this.contentSanitizer.safeJson(post.json_metadata || '{}');
        let meta = {};
        try { meta = JSON.parse(safeMetaStr); } catch (e) {}

        const rawDesc = typeof meta.description === 'string' ? meta.description : '';
        // One image in an artwork's description (see sanitizePost below).
        const descriptionHtml = rawDesc
            ? this.contentSanitizer.renderDescription(rawDesc, contentType === 'pixel_art' ? POST_DESCRIPTION_RENDER : undefined)
            : '';
        const summary = contentType === 'pixel_art'
            ? this.contentSanitizer.extractPlainText(rawDesc).slice(0, 500)
            : this.contentSanitizer.extractPlainText(post.body || '').slice(0, 500);

        return {
            _entity_type: 'post',
            _content_type: contentType,
            _sanitized: true,
            _stored_at: Date.now(),
            _images: processed.images || [],
            _links: processed.links || [],
            _summary: summary,
            _description_html: descriptionHtml,
            _word_count: processed.wordCount || 0,
            id: post.id || 0,
            author: post.author || '',
            permlink: post.permlink || '',
            title: post.title || '',
            body: processed.html || '',
            json_metadata: safeMetaStr,
            category: post.category || '',
            parent_author: post.parent_author || '',
            parent_permlink: post.parent_permlink || '',
            created: VALIDATORS.safe_timestamp(post.created),
            last_update: VALIDATORS.safe_timestamp(post.last_update ?? post.updated),
            active: VALIDATORS.safe_timestamp(post.active),
            cashout_time: VALIDATORS.safe_timestamp(post.cashout_time),
            last_payout: VALIDATORS.safe_timestamp(post.last_payout),
            depth: post.depth ?? 0,
            children: post.children ?? 0,
            net_votes: post.net_votes ?? 0,
            author_reputation: this.formatter.reputation(post.author_reputation),
            pending_payout_value: translateAssetFromChain(post.pending_payout_value || '0.000 PXS'),
            total_payout_value: translateAssetFromChain(post.total_payout_value || '0.000 PXS'),
            curator_payout_value: translateAssetFromChain(post.curator_payout_value || '0.000 PXS'),
            url: post.url || '',

            // Community & moderation (bridge-enriched fields)
            community:       this.contentSanitizer.safeString(post.community || '', 64),
            community_title: this.contentSanitizer.safeString(post.community_title || '', 256),
            author_role:     VALIDATORS.safe_community_role(post.author_role),
            author_title:    this.contentSanitizer.safeString(post.author_title || '', 256),
            stats:           VALIDATORS.safe_stats(post.stats),
            is_paidout:      VALIDATORS.safe_bool(post.is_paidout) ?? false,
        };
    }

    /**
     * Process a comment through pixa-content WASM sanitizer (stricter subset)
     * No headings, tables, or iframes allowed in comments.
     * v3.4.0: Uses SanitizationPipeline if available.
     *
     * @param {object} comment - Raw comment object from blockchain
     * @param {object} [renderOptions] - Override render options
     * @returns {object|null} Processed comment with html, images, links
     */
    processComment(comment, renderOptions = {}) {
        if (!comment) return null;

        // SECURITY PATCH (v3.5.2-patched): Require sanitizer — fail-closed
        if (!this.sanitizerReady) {
            throw new PixaAPIError('Cannot process comment: content sanitizer not ready', 'SANITIZER_NOT_READY');
        }

        // v3.5.2: Re-validate _sanitized flag
        if (comment._sanitized && comment._entity_type === 'comment' && comment._stored_at &&
            (Date.now() - comment._stored_at) < PixaProxyAPI.SANITIZED_FRESHNESS_MS) {
            return comment;
        }

        if (this.sanitizationPipeline) {
            return this.sanitizationPipeline.sanitizeComment(comment, renderOptions);
        }

        // Legacy fallback — build field-by-field, NO spread of raw data.
        const processed = this.contentSanitizer.renderComment(comment.body || '', renderOptions);
        const safeMetaStr = this.contentSanitizer.safeJson(comment.json_metadata || '{}');
        return {
            _entity_type: 'comment',
            _sanitized: true,
            _stored_at: Date.now(),
            _images: processed.images || [],
            _links: processed.links || [],
            _word_count: processed.wordCount || 0,
            id: comment.id || 0,
            author: comment.author || '',
            permlink: comment.permlink || '',
            title: '',
            body: processed.html || '',
            json_metadata: safeMetaStr,
            parent_author: comment.parent_author || '',
            parent_permlink: comment.parent_permlink || '',
            created: VALIDATORS.safe_timestamp(comment.created),
            last_update: VALIDATORS.safe_timestamp(comment.last_update ?? comment.updated),
            active: VALIDATORS.safe_timestamp(comment.active),
            cashout_time: VALIDATORS.safe_timestamp(comment.cashout_time),
            last_payout: VALIDATORS.safe_timestamp(comment.last_payout),
            depth: comment.depth ?? 1,
            children: comment.children ?? 0,
            net_votes: comment.net_votes ?? 0,
            author_reputation: this.formatter.reputation(comment.author_reputation),
            pending_payout_value: translateAssetFromChain(comment.pending_payout_value || '0.000 PXS'),
            total_payout_value: translateAssetFromChain(comment.total_payout_value || '0.000 PXS'),
            curator_payout_value: translateAssetFromChain(comment.curator_payout_value || '0.000 PXS'),
            root_author: comment.root_author || '',
            root_permlink: comment.root_permlink || '',
            url: comment.url || '',

            // Community & moderation (bridge-enriched fields)
            community:       this.contentSanitizer.safeString(comment.community || '', 64),
            community_title: this.contentSanitizer.safeString(comment.community_title || '', 256),
            author_role:     VALIDATORS.safe_community_role(comment.author_role),
            author_title:    this.contentSanitizer.safeString(comment.author_title || '', 256),
            stats:           VALIDATORS.safe_stats(comment.stats),
            is_paidout:      VALIDATORS.safe_bool(comment.is_paidout) ?? false,
        };
    }

    /**
     * Process a transaction memo for display.
     * Bold, italic, @mentions, #hashtags only. No images, lists, or blocks.
     * v0.2: New method using sanitizeMemo tier.
     *
     * @param {string} memo - Raw memo string
     * @returns {{ html: string }} Sanitized memo
     */
    processMemo(memo) {
        if (!memo) return { html: '' };
        return this.contentSanitizer.renderMemo(memo);
    }

    /**
     * Extract clean plain text from a post/comment body
     * Strips all HTML/Markdown formatting.
     *
     * @param {string} body - Raw body content
     * @returns {string} Clean plain text
     */
    extractPlainText(body) {
        return this.contentSanitizer.extractPlainText(body || '');
    }

    /**
     * TF-IDF extractive summarization of content
     *
     * @param {string} body - Raw body content
     * @param {number} [sentenceCount=3] - Number of top sentences to extract
     * @returns {{ summary: string, keywords: Array, sentences: Array }}
     */
    summarizeContent(body, sentenceCount = 3) {
        return this.contentSanitizer.summarize(body || '', sentenceCount);
    }

    /**
     * Validate and sanitize a username (HIVE-compatible: 3-16 chars, a-z0-9.-)
     *
     * @param {string} rawUsername
     * @returns {string} Sanitized username, or '' if invalid
     */
    sanitizeUsername(rawUsername) {
        return this.contentSanitizer.sanitizeUsername(rawUsername);
    }

    // ─────────────────────────────────────────────
    // Sanitization Primitives — for dangerouslySetInnerHTML
    // ─────────────────────────────────────────────
    // Every string rendered via dangerouslySetInnerHTML MUST pass through
    // one of these methods first. Each uses a different WASM tier with
    // different tag/attribute allowlists.

    /**
     * Sanitize HTML for post-level rendering (full markdown).
     * Allows: headings, tables, images, figures, lists, blockquotes, code,
     *         links, inline formatting, details/summary.
     * Strips: script, style, iframe, video, audio, form, embed, object.
     *
     * Use for: post body content rendered via dangerouslySetInnerHTML.
     *
     * @param {string} html - Raw HTML or markdown text
     * @returns {string} Sanitized HTML safe for innerHTML
     */
    sanitizePostHTML(html) {
        if (!html) return '';
        const result = this.contentSanitizer.renderPost(html);
        return result.html || '';
    }

    /**
     * Sanitize HTML for comment-level rendering.
     * Allows: lists, blockquotes, code, links, inline formatting, and ONE
     *         image (the first; class "pixa-comment-image", proxied, lazy).
     * Strips: headings, tables, further images, iframes, and everything
     *         post-only.
     *
     * Use for: comment bodies rendered via dangerouslySetInnerHTML.
     *
     * @param {string} html - Raw HTML or markdown text
     * @returns {string} Sanitized HTML safe for innerHTML
     */
    sanitizeCommentHTML(html) {
        if (!html) return '';
        const result = this.contentSanitizer.renderComment(html);
        return result.html || '';
    }

    /**
     * Sanitize HTML for memo-level rendering (inline only).
     * Allows: bold, italic, @mentions, #hashtags.
     * Strips: everything else (no lists, no blocks, no links, no images).
     *
     * Use for: transaction memos rendered via dangerouslySetInnerHTML.
     *
     * @param {string} html - Raw HTML or markdown text
     * @returns {string} Sanitized HTML safe for innerHTML
     */
    sanitizeMemoHTML(html) {
        if (!html) return '';
        const result = this.contentSanitizer.renderMemo(html);
        return result.html || '';
    }

    /**
     * Sanitize a description or any user-supplied text for safe innerHTML rendering.
     * Uses comment-tier: lists, blockquotes, code, links, inline formatting.
     * No images, no headings, no tables. (A post's own description is
     * rendered by sanitizePost with one image allowed — see
     * POST_DESCRIPTION_RENDER — not through this method.)
     *
     * Use for: json_metadata.description, profile "about" text, or any
     * user-supplied text field displayed via dangerouslySetInnerHTML.
     *
     * @param {string} text - Raw text, HTML, or markdown
     * @returns {string} Sanitized HTML safe for innerHTML
     */
    sanitizeDescription(text) {
        if (!text) return '';
        return this.contentSanitizer.renderDescription(text);
    }

    /**
     * Strip ALL HTML and return plain text only.
     * Use for: generating summaries, search indexing, notifications,
     * or anywhere markup is not wanted.
     *
     * @param {string} text - Raw HTML, markdown, or text
     * @param {number} [maxLen=0] - Maximum length (0 = unlimited)
     * @returns {string} Plain text with all HTML removed
     */
    sanitizeText(text, maxLen = 0) {
        if (!text) return '';
        const plain = this.contentSanitizer.extractPlainText(text);
        if (maxLen > 0 && plain.length > maxLen) {
            return plain.slice(0, maxLen);
        }
        return plain;
    }

    /**
     * Last-guard sanitizer — call at the dangerouslySetInnerHTML boundary.
     * Defense-in-depth: re-sanitizes content even if already sanitized at the data layer.
     *
     * @param {string} html — HTML content to sanitize
     * @param {'post'|'comment'|'memo'} [tier='post'] — Sanitization strictness
     * @returns {string} Safe HTML string
     */
    sanitizeForInjection(html, tier = 'post') {
        if (wasmSanitizeForInjection) {
            return wasmSanitizeForInjection(html, tier);
        }
        // Fallback: use existing tier-specific methods
        if (tier === 'memo') return this.sanitizeMemoHTML(html);
        if (tier === 'comment') return this.sanitizeCommentHTML(html);
        return this.sanitizePostHTML(html);
    }

    /**
     * Whether the client is currently online.
     * @returns {boolean}
     */
    get isOnline() {
        return this.connectivity ? this.connectivity.isOnline : true;
    }

    /**
     * Get pending (queued) broadcast operations.
     * @returns {Promise<object[]>}
     */
    async getPendingBroadcasts() {
        if (!this.broadcastQueue) return [];
        return this.broadcastQueue.getPending();
    }

    /**
     * Get count of pending broadcast operations.
     * @returns {Promise<number>}
     */
    async getPendingBroadcastCount() {
        if (!this.broadcastQueue) return 0;
        return this.broadcastQueue.getPendingCount();
    }

    /**
     * Manually drain the broadcast queue (retry pending ops).
     * @returns {Promise<{succeeded: number, failed: number, cancelled: number}>}
     */
    async drainBroadcastQueue() {
        if (!this.broadcastQueue) return { succeeded: 0, failed: 0, cancelled: 0 };
        return this.broadcastQueue.drain();
    }

    /**
     * Get current active account
     * @returns {Promise<string|null>}
     */
    async getActiveAccount() {
        return this.sessionManager?.getActiveAccount() || null;
    }

    /**
     * Check if user is logged in with valid session
     * @returns {Promise<boolean>}
     */
    async isLoggedIn() {
        const account = await this.sessionManager?.getActiveAccount();
        if (!account) return false;
        return this.sessionManager.isSessionValid(account);
    }

    /**
     * Subscribe to events
     * @param {string} event
     * @param {Function} callback
     */
    on(event, callback) {
        this.eventEmitter.on(event, callback);
        return this;
    }

    /**
     * Unsubscribe from events
     * @param {string} event
     * @param {Function} callback
     */
    off(event, callback) {
        this.eventEmitter.off(event, callback);
        return this;
    }

    /**
     * Subscribe to event once
     * @param {string} event
     * @param {Function} callback
     */
    once(event, callback) {
        this.eventEmitter.once(event, callback);
        return this;
    }
}

// ============================================
// Database API Group
// ============================================

class DatabaseAPI {
    constructor(proxy) { this.proxy = proxy; }

    async call(method, params = []) {
        return this.proxy.client.call('condenser_api', method, params);
    }

    async getDatabaseInfo() {
        return this.call('get_database_info');
    }

    // ========================================================================
    // database_api.* — Modern AppBase methods (v4.3.0)
    // ========================================================================
    // These methods call database_api directly rather than via the condenser
    // shim. They are the canonical AppBase endpoints and should be preferred
    // for new code paths.
    // ========================================================================

    /**
     * Generic helper for database_api.* calls with try/catch + fallback.
     * @param {string} method
     * @param {object} params
     * @param {*} fallback - Value to return on failure (default [])
     * @returns {Promise<*>}
     * @private
     */
    async _db(method, params = {}, fallback = []) {
        try {
            return await this.proxy.client.call('database_api', method, params);
        } catch (e) {
            console.warn(`[DatabaseAPI] ${method} failed:`, e.message);
            return fallback;
        }
    }

    // ── find_* family (look up by exact key) ────────────────────────────────

    /**
     * Find accounts by exact names (modern AppBase replacement for
     * condenser_api.get_accounts). Returns raw AppBase account shape.
     * @param {string[]} accounts - Account names
     * @param {boolean} [delayedVotesActive=true]
     * @returns {Promise<object[]>}
     */
    async findAccounts(accounts, delayedVotesActive = true) {
        const normalized = (accounts || []).map(a => normalizeAccount(a)).filter(Boolean);
        if (!normalized.length) return [];
        const result = await this._db('find_accounts', {
            accounts: normalized,
            delayed_votes_active: delayedVotesActive
        }, null);
        return result?.accounts || [];
    }

    /**
     * Find comments/posts by [author, permlink] tuples.
     * @param {Array<[string,string]>} comments
     * @returns {Promise<object[]>}
     */
    async findComments(comments) {
        if (!Array.isArray(comments) || !comments.length) return [];
        const result = await this._db('find_comments', { comments }, null);
        return result?.comments || [];
    }

    /**
     * Find votes for a given post.
     * @param {string} author
     * @param {string} permlink
     * @returns {Promise<object[]>}
     */
    async findVotes(author, permlink) {
        const result = await this._db('find_votes', {
            author: normalizeAccount(author),
            permlink
        }, null);
        return result?.votes || [];
    }

    /**
     * Find pending change-recovery-account requests for an account.
     * @param {string[]} accounts
     * @returns {Promise<object[]>}
     */
    async findChangeRecoveryAccountRequests(accounts) {
        const normalized = (accounts || []).map(normalizeAccount).filter(Boolean);
        if (!normalized.length) return [];
        const result = await this._db('find_change_recovery_account_requests', {
            accounts: normalized
        }, null);
        return result?.requests || [];
    }

    /**
     * Find pending collateralized-convert (HIVE→HBD) requests.
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async findCollateralizedConversionRequests(account) {
        const result = await this._db('find_collateralized_conversion_requests', {
            account: normalizeAccount(account)
        }, null);
        return result?.requests || [];
    }

    /**
     * Find active decline-voting-rights requests.
     * @param {string[]} accounts
     * @returns {Promise<object[]>}
     */
    async findDeclineVotingRightsRequests(accounts) {
        const normalized = (accounts || []).map(normalizeAccount).filter(Boolean);
        if (!normalized.length) return [];
        const result = await this._db('find_decline_voting_rights_requests', {
            accounts: normalized
        }, null);
        return result?.requests || [];
    }

    /**
     * Find escrows where the given account is `from`.
     * @param {string} from
     * @returns {Promise<object[]>}
     */
    async findEscrows(from) {
        const result = await this._db('find_escrows', {
            from: normalizeAccount(from)
        }, null);
        return result?.escrows || [];
    }

    /**
     * Find pending HBD→HIVE conversion requests for an account.
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async findHbdConversionRequests(account) {
        const result = await this._db('find_hbd_conversion_requests', {
            account: normalizeAccount(account)
        }, null);
        return result?.requests || [];
    }

    /**
     * Find open limit orders for an account.
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async findLimitOrders(account) {
        const result = await this._db('find_limit_orders', {
            account: normalizeAccount(account)
        }, null);
        return result?.orders || [];
    }

    /**
     * Find owner authority history entries for an account.
     * @param {string} owner
     * @returns {Promise<object[]>}
     */
    async findOwnerHistories(owner) {
        const result = await this._db('find_owner_histories', {
            owner: normalizeAccount(owner)
        }, null);
        return result?.owner_auths || [];
    }

    /**
     * Find pending savings withdrawals for an account.
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async findSavingsWithdrawals(account) {
        const result = await this._db('find_savings_withdrawals', {
            account: normalizeAccount(account)
        }, null);
        return result?.withdrawals || [];
    }

    /**
     * Find upcoming vesting-delegation expirations for an account.
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async findVestingDelegationExpirations(account) {
        const result = await this._db('find_vesting_delegation_expirations', {
            account: normalizeAccount(account)
        }, null);
        return result?.delegations || [];
    }

    /**
     * Find active vesting delegations originating from an account.
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async findVestingDelegations(account) {
        const result = await this._db('find_vesting_delegations', {
            account: normalizeAccount(account)
        }, null);
        return result?.delegations || [];
    }

    /**
     * Find withdraw-vesting routes for an account.
     * @param {string} account
     * @param {string} [order='by_withdraw_route']
     * @returns {Promise<object[]>}
     */
    async findWithdrawVestingRoutes(account, order = 'by_withdraw_route') {
        const result = await this._db('find_withdraw_vesting_routes', {
            account: normalizeAccount(account),
            order
        }, null);
        return result?.routes || [];
    }

    // ── list_* family (paginated enumeration) ────────────────────────────────

    /**
     * List accounts with pagination.
     * @param {object} [params]
     * @param {string} [params.start='']
     * @param {number} [params.limit=100]
     * @param {string} [params.order='by_name']
     * @returns {Promise<object[]>}
     */
    async listAccounts({ start = '', limit = 100, order = 'by_name' } = {}) {
        const result = await this._db('list_accounts', { start, limit, order }, null);
        return result?.accounts || [];
    }

    async listChangeRecoveryAccountRequests({ start = '', limit = 100, order = 'by_account' } = {}) {
        const result = await this._db('list_change_recovery_account_requests', {
            start, limit, order
        }, null);
        return result?.requests || [];
    }

    async listComments({ start = [], limit = 100, order = 'by_cashout_time' } = {}) {
        const result = await this._db('list_comments', { start, limit, order }, null);
        return result?.comments || [];
    }

    async listDeclineVotingRightsRequests({ start = '', limit = 100, order = 'by_account' } = {}) {
        const result = await this._db('list_decline_voting_rights_requests', {
            start, limit, order
        }, null);
        return result?.requests || [];
    }

    async listEscrows({ start = [], limit = 100, order = 'by_from_id' } = {}) {
        const result = await this._db('list_escrows', { start, limit, order }, null);
        return result?.escrows || [];
    }

    async listHbdConversionRequests({ start = [], limit = 100, order = 'by_conversion_date' } = {}) {
        const result = await this._db('list_hbd_conversion_requests', {
            start, limit, order
        }, null);
        return result?.requests || [];
    }

    async listLimitOrders({ start = [], limit = 100, order = 'by_price' } = {}) {
        const result = await this._db('list_limit_orders', { start, limit, order }, null);
        return result?.orders || [];
    }

    async listOwnerHistories({ start = [], limit = 100 } = {}) {
        // list_owner_histories takes {start:[account, last_valid_time], limit}
        const result = await this._db('list_owner_histories', { start, limit }, null);
        return result?.owner_auths || [];
    }

    async listSavingsWithdrawals({ start = [], limit = 100, order = 'by_from_id' } = {}) {
        const result = await this._db('list_savings_withdrawals', {
            start, limit, order
        }, null);
        return result?.withdrawals || [];
    }

    async listVestingDelegationExpirations({ start = [], limit = 100, order = 'by_expiration' } = {}) {
        const result = await this._db('list_vesting_delegation_expirations', {
            start, limit, order
        }, null);
        return result?.delegations || [];
    }

    async listVestingDelegations({ start = [], limit = 100, order = 'by_delegation' } = {}) {
        const result = await this._db('list_vesting_delegations', {
            start, limit, order
        }, null);
        return result?.delegations || [];
    }

    async listVotes({ start = [], limit = 100, order = 'by_comment_voter' } = {}) {
        const result = await this._db('list_votes', { start, limit, order }, null);
        return result?.votes || [];
    }

    async listWithdrawVestingRoutes({ start = [], limit = 100, order = 'by_withdraw_route' } = {}) {
        const result = await this._db('list_withdraw_vesting_routes', {
            start, limit, order
        }, null);
        return result?.routes || [];
    }

    // ── Miscellaneous database_api.* ────────────────────────────────────────

    /**
     * Get all reward funds (plural, AppBase).
     * Unlike condenser get_reward_fund (which takes one name), this returns all.
     * @returns {Promise<object[]>}
     */
    async getRewardFunds() {
        const result = await this._db('get_reward_funds', {}, null);
        return result?.funds || [];
    }

    /**
     * Get hardfork properties (current + processed HFs + next scheduled).
     * @returns {Promise<object|null>}
     */
    async getHardforkProperties() {
        return this._db('get_hardfork_properties', {}, null);
    }
}

// ============================================
// Tags API Group
// ============================================

class TagsAPI {
    constructor(proxy) { this.proxy = proxy; }

    /**
     * Internal: Fetch and sanitize discussions for a tag.
     * Hits the network on every call — no persistence layer.
     * @param {string} sort - Sort category (trending, created, hot, etc.)
     * @param {object} query - Query parameters { tag, limit, start_author, start_permlink }
     * @returns {Promise<object[]>} Sanitized discussions
     * @private
     */
    async _fetchDiscussions(sort, query) {
        const q = {
            tag: query.tag || '',
            limit: parseInt(query.limit, 10) || 20
        };
        if (query.start_author) q.start_author = query.start_author;
        if (query.start_permlink) q.start_permlink = query.start_permlink;

        let rawResults = null;
        try {
            // dpixa client.database.getDiscussions(sort, query) — the canonical
            // database-API path for tag discussions. Forwards { tag, limit,
            // start_author, start_permlink } as documented; for sort='created'
            // this returns posts ordered by head-block creation time, which is
            // what Feed.js relies on for "latest posts".
            rawResults = await this.proxy.client.database.getDiscussions(sort, q);
        } catch (e) {
            console.warn(`[TagsAPI] getDiscussions(${sort}) failed:`, e.message);
            return [];
        }

        if (!rawResults || !Array.isArray(rawResults)) return [];

        // FAIL-CLOSED: never serve raw, unsanitized content.
        if (!this.proxy.sanitizationPipeline) {
            console.error('[TagsAPI] Sanitizer pipeline not available — refusing to serve raw content');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeContentList(rawResults, 'TagsAPI');
    }

    async getTrendingTags(afterTag = null, limit = 100) {
        try {
            const result = await this.proxy.client.call('condenser_api', 'get_trending_tags', [afterTag, limit]);
            return result || [];
        } catch (e) {
            console.warn('[TagsAPI] get_trending_tags failed:', e.message);
            return [];
        }
    }

    async getDiscussionsByTrending(query) {
        return this._fetchDiscussions('trending', query);
    }

    async getDiscussionsByCreated(query) {
        return this._fetchDiscussions('created', query);
    }

    async getDiscussionsByHot(query) {
        return this._fetchDiscussions('hot', query);
    }

    async getDiscussionsByPromoted(query) {
        return this._fetchDiscussions('promoted', query);
    }

    async getDiscussionsByPayout(query) {
        return this._fetchDiscussions('cashout', { ...query, sort_mapped: 'cashout' });
    }

    async getDiscussionsByVotes(query) {
        return this._fetchDiscussions('votes', query);
    }

    async getDiscussionsByActive(query) {
        return this._fetchDiscussions('active', query);
    }

    async getDiscussionsByChildren(query) {
        return this._fetchDiscussions('children', query);
    }

    async getDiscussionsByMuted(query) {
        console.warn('[TagsAPI] getDiscussionsByMuted: muted sort not available in database API');
        return [];
    }
}

// ============================================
// Blocks API Group
// ============================================

/**
 * AppBase namespaces (block_api, account_history_api) encode an operation as
 * `{ type: "vote_operation", value: {…} }`, while every consumer in the app —
 * BlockViewer, the blockchain.getOperations() generator, getOperationUser()
 * switches — was written against the condenser tuple `["vote", {…}]`. These
 * helpers translate the AppBase shape back to that tuple so the switch of RPC
 * namespace below is invisible to callers. Legacy tuples pass through untouched.
 */
function legacyOperationFromAppbase(op) {
    if (Array.isArray(op)) return op;                       // already ["type", {…}]
    if (!op || typeof op !== 'object') return op;
    const type = (typeof op.type === 'string') ? op.type.replace(/_operation$/, '') : op.type;
    return [type, (op.value !== undefined ? op.value : {})];
}

/**
 * account_history_api.get_ops_in_block entry → condenser applied-operation
 * shape. `virtual_op` is a uint32 counter on older account-history plugins and
 * a boolean on HAF-backed nodes; both are collapsed to a number (0 = real op,
 * > 0 = virtual) so `op.virtual_op > 0` keeps meaning "virtual" everywhere.
 */
function legacyAppliedOperation(entry) {
    if (!entry || typeof entry !== 'object') return entry;
    const v = entry.virtual_op;
    const virtualOp = (v === true) ? 1 : (v === false ? 0 : (Number(v) || 0));
    return { ...entry, virtual_op: virtualOp, op: legacyOperationFromAppbase(entry.op) };
}

/** block_api.get_block payload → signed block with tuple-shaped operations. */
function legacyBlockFromAppbase(block) {
    if (!block || typeof block !== 'object') return block;
    if (!Array.isArray(block.transactions)) return block;
    return {
        ...block,
        transactions: block.transactions.map(tx => (
            (tx && Array.isArray(tx.operations))
                ? { ...tx, operations: tx.operations.map(legacyOperationFromAppbase) }
                : tx
        ))
    };
}

class BlocksAPI {
    constructor(proxy) { this.proxy = proxy; }

    /**
     * Full signed block via block_api.get_block (reversible blocks included).
     * Operations are returned in the condenser tuple shape — see
     * legacyBlockFromAppbase().
     * @param {number} blockNum
     * @returns {Promise<object|null>} null when the block does not exist (yet)
     */
    async getBlock(blockNum) {
        const result = await this.proxy.client.call('block_api', 'get_block', {
            block_num: blockNum
        });
        return result?.block ? legacyBlockFromAppbase(result.block) : null;
    }

    async getBlockHeader(blockNum) {
        return this.proxy.client.database.getBlockHeader(blockNum);
    }

    /**
     * Every operation applied in a block — real ones AND virtual ones
     * (producer_reward, curation_reward, fill_vesting_withdraw, …) — via
     * account_history_api.get_ops_in_block. `include_reversible` is on so the
     * head block, which the live BlockViewer opens on, is not empty until it
     * becomes irreversible.
     * @param {number}  blockNum
     * @param {boolean} [onlyVirtual=false] - true → virtual operations only
     * @returns {Promise<object[]>} condenser applied-operation entries:
     *   { trx_id, block, trx_in_block, op_in_trx, virtual_op, timestamp, op: [type, payload] }
     */
    async getOpsInBlock(blockNum, onlyVirtual = false) {
        const result = await this.proxy.client.call('account_history_api', 'get_ops_in_block', {
            block_num: blockNum,
            only_virtual: Boolean(onlyVirtual),
            include_reversible: true
        });
        const ops = Array.isArray(result?.ops) ? result.ops : [];
        return ops.map(legacyAppliedOperation);
    }

    /**
     * Retrieve a range of full, signed blocks in a single call.
     * @param {number} startingBlockNum - First block number (inclusive)
     * @param {number} count - Maximum number of blocks to return
     * @returns {Promise<object[]>} Array of signed blocks
     */
    async getBlockRange(startingBlockNum, count) {
        try {
            const result = await this.proxy.client.call('block_api', 'get_block_range', {
                starting_block_num: startingBlockNum,
                count
            });
            return result?.blocks || [];
        } catch (e) {
            console.warn('[BlocksAPI] get_block_range failed:', e.message);
        }
        return [];
    }

    /**
     * Enumerate virtual operations within a block range.
     * Allows filtering by operation type via bitmask.
     * @param {object} params
     * @param {number} params.blockRangeBegin - Starting block number (inclusive)
     * @param {number} params.blockRangeEnd - Ending block number (exclusive)
     * @param {boolean} [params.includeReversible=false] - Include reversible blocks
     * @param {boolean} [params.groupByBlock=false] - Group results by block
     * @param {number} [params.operationBegin=0] - Starting virtual op in block
     * @param {number} [params.limit=1000] - Max operations to return
     * @param {number} [params.filter] - Bitmask filter for virtual op types
     * @returns {Promise<object>} { ops, ops_by_block, next_block_range_begin, next_operation_begin }
     */
    async enumVirtualOps(params = {}) {
        const {
            blockRangeBegin, blockRangeEnd,
            includeReversible = false, groupByBlock = false,
            operationBegin = 0, limit = 1000, filter
        } = params;

        if (blockRangeBegin === undefined || blockRangeEnd === undefined) {
            throw new PixaAPIError('blockRangeBegin and blockRangeEnd are required', 'INVALID_PARAMS');
        }

        const apiParams = {
            block_range_begin: blockRangeBegin,
            block_range_end: blockRangeEnd,
            include_reversible: true,
            group_by_block: groupByBlock,
            operation_begin: operationBegin,
            limit
        };
        if (filter !== undefined) apiParams.filter = filter;

        try {
            return await this.proxy.client.call('account_history_api', 'enum_virtual_ops', apiParams);
        } catch (e) {
            console.warn('[BlocksAPI] enum_virtual_ops failed:', e.message);
        }
        return { ops: [] };
    }
}

// ============================================
// Globals API Group
// ============================================

class GlobalsAPI {
    constructor(proxy) { this.proxy = proxy; }

    async _fetch(label, fetchFn) {
        try {
            return await fetchFn();
        } catch (e) {
            console.warn(`[GlobalsAPI] ${label} failed:`, e.message);
            return null;
        }
    }

    async getDynamicGlobalProperties() {
        return this._fetch('dynamic_global_props',
            () => this.proxy.client.database.getDynamicGlobalProperties());
    }

    async getChainProperties() {
        return this._fetch('chain_props',
            () => this.proxy.client.database.getChainProperties());
    }

    async getFeedHistory() {
        return this._fetch('feed_history',
            () => this.proxy.client.call('condenser_api', 'get_feed_history'));
    }

    async getCurrentMedianHistoryPrice() {
        return this._fetch('median_history_price',
            () => this.proxy.client.database.getCurrentMedianHistoryPrice());
    }

    async getHardforkVersion() {
        return this._fetch('hardfork_version',
            () => this.proxy.client.call('condenser_api', 'get_hardfork_version'));
    }

    async getRewardFund(name = 'post') {
        return this._fetch(`reward_fund_${name}`,
            () => this.proxy.client.call('condenser_api', 'get_reward_fund', [name]));
    }

    async getVestingDelegations(account, from = '', limit = 100) {
        return this.proxy.client.database.getVestingDelegations(account, from, limit);
    }

    async getConfig() {
        return this._fetch('chain_config',
            () => this.proxy.client.database.getConfig());
    }

    async getVersion() {
        return this._fetch('chain_version',
            () => this.proxy.client.database.getVersion());
    }

    /**
     * Get vesting delegations that are expiring (returning to delegator)
     * @param {string} account - Delegator account
     * @param {string} afterDate - ISO date string to start from
     * @param {number} limit - Max results
     * @returns {Promise<object[]>}
     */
    async getExpiringVestingDelegations(account, afterDate = '', limit = 100) {
        const normalizedAccount = normalizeAccount(account);
        try {
            return await this.proxy.client.call('condenser_api', 'get_expiring_vesting_delegations', [normalizedAccount, afterDate, limit]);
        } catch (e) {
            console.warn('[GlobalsAPI] get_expiring_vesting_delegations failed:', e.message);
        }
        return [];
    }

    /**
     * Get conversion requests for an account
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async getConversionRequests(account) {
        const normalizedAccount = normalizeAccount(account);
        try {
            return await this.proxy.client.call('condenser_api', 'get_conversion_requests', [normalizedAccount]);
        } catch (e) {
            console.warn('[GlobalsAPI] get_conversion_requests failed:', e.message);
        }
        return [];
    }

    /**
     * Get collateralized conversion requests for an account
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async getCollateralizedConversionRequests(account) {
        const normalizedAccount = normalizeAccount(account);
        try {
            return await this.proxy.client.call('condenser_api', 'get_collateralized_conversion_requests', [normalizedAccount]);
        } catch (e) {
            console.warn('[GlobalsAPI] get_collateralized_conversion_requests failed:', e.message);
        }
        return [];
    }
}

// ============================================
// Prices API Group
// ============================================

/**
 * Pricing logic for PXS/PXA/PXP.
 *
 * Economic model
 * --------------
 * There is no fiat on chain. Witnesses publish a median price feed via
 * feed_publish ops, shaped
 *   { base: "X PXS", quote: "Y PIXA" }
 * and expressing ONLY the PXS↔PXA ratio:
 *
 *   ratio = quote_PIXA / base_PXS              // PXA per 1 PXS (the chain "base/quote")
 *
 * Plausible means MIN_PLAUSIBLE_RATIO–MAX_PLAUSIBLE_RATIO PXA per PXS. Outside
 * that window — including the bootstrap placeholder `{0.001 PXS, 0.001 PIXA}`,
 * which reads as 1:1 — the feed is treated as unset and DESIGN_RATIO is used.
 *
 * PXA is the ONLY token anchored in USD; PXS is always derived from it:
 *
 *     PXA/USD = market price of PXA        (getPXAUSDPrice)
 *     PXS/USD = PXA/USD × ratio
 *
 * PXS cannot be known without PXA: the ratio witnesses publish is a median of
 * Big Mac prices expressed in PXA, and turning it into a dollar figure needs
 * exactly one external input — what a PXA trades for. PXS is never a USD
 * anchor, so there is no "PXS fixed, PXA derived" mode.
 *
 * Where PXA/USD comes from depends on the market switch:
 *
 *   EXCHANGE_ENABLED = true    (today — PXA trades, read from pixa.markets)
 *     PXA/USD = what PXA actually traded for (EXCHANGE.url, first usable of
 *     EXCHANGE.path); falls back to the last live read, then to
 *     PXA_USD_ANCHOR, when the market cannot be read.
 *
 *   EXCHANGE_ENABLED = false   (offline / testing)
 *     PXA/USD = PXA_USD_ANCHOR. No network.
 *
 * Either way PXS = PXA × ratio, so flipping the switch never changes the
 * derivation direction — only where the PXA figure is read from. PXS is a
 * median of value, NOT a peg to the US Big Mac: when PXA moves on the market,
 * PXS/USD moves with it until the witness feed re-prices the ratio.
 *
 * PXP is PXA-denominated staked influence, so it follows PXA/USD.
 *
 * Consumer API
 * ------------
 *   const { pxaUsd, pxsUsd, anchor, source, ratio, feedRatio, exchange, isReal }
 *       = await api.prices.get();
 *
 *   anchor     'pxa'                                     PXA is the USD-anchored side (always)
 *   source     'design' | 'feed'                         where the ratio came from
 *   ratio      effective PXA-per-PXS used                (feedRatio when plausible, else DESIGN_RATIO)
 *   feedRatio  raw chain ratio, even when rejected       (null when the feed could not be read)
 *   exchange   'off' | 'placeholder' | 'live' | 'stale'  state of the market leg:
 *              'off' = switch is false, PXA_USD_ANCHOR in use; 'placeholder' =
 *              switch on but no ticker URL / no read ever succeeded (anchor in
 *              use); 'live' = ticker read; 'stale' = last live read reused
 *   pxaSource  which EXCHANGE.path entry the live PXA figure came from
 *              (null unless exchange is 'live' or 'stale')
 *
 * Or sync (returns anchor/design values until first fetch, then last known):
 *   const { pxaUsd, pxsUsd } = api.prices.getSync();
 *
 * Reactive consumers:
 *   api.eventEmitter.on('prices_updated', ({ pxaUsd, pxsUsd, ... }) => { ... });
 *
 * Values are kept in memory only — refreshed from chain on demand, never
 * written to LacertaDB.
 */
class PricesAPI {
    // ── Anchor ──────────────────────────────────────────────────────────────

    /**
     * Fallback USD value of 1 PXA: 2.5 US cents, the middle of the 1–4 cent
     * range PXA trades in (Dec 2026). It is only the first-paint seed, what
     * getPXAUSDPrice() returns while the market switch is off, and what the
     * reader falls back to when pixa.markets cannot be read and no earlier
     * live read exists. The live figure always replaces it. PXS is never
     * anchored: it is PXA × ratio.
     */
    static PXA_USD_ANCHOR = 0.025;

    /** @deprecated alias of PXA_USD_ANCHOR, kept for external readers. */
    static EXCHANGE_PXA_USD_PLACEHOLDER = this.PXA_USD_ANCHOR;

    /**
     * Market switch for the PXA leg. Both settings derive PXS = PXA × ratio;
     * the switch only chooses where PXA/USD is read from:
     *   true  → EXCHANGE (pixa.markets), stale-on-error, anchor as
     *           last resort                                       (today)
     *   false → PXA_USD_ANCHOR, no network
     * Per-instance runtime override: api.prices.setExchangeEnabled(bool).
     */
    static EXCHANGE_ENABLED = true;

    /**
     * US Big Mac price from the latest edition of The Economist's index
     * (Jul 2026). One PXS references one Big Mac, so this is the design PXS
     * in USD while the witness feed is unset/bootstrap — the same series the
     * wallet's PXS chart plots. Bump it with each new edition.
     */
    static DESIGN_BIG_MAC_USD = 6.22;

    /**
     * Design PXS/PXA ratio (PXA per PXS), used ONLY when the witness feed
     * cannot be read or is unset/bootstrap: a $6.22 Big Mac is 248.8 PXA at
     * 2.5 cents, so the seed PXS lands at 0.025 × 248.8 = $6.22.
     */
    static DESIGN_RATIO = this.DESIGN_BIG_MAC_USD / this.PXA_USD_ANCHOR;

    // The feed is ~230 PXA per PXS with PXA at 2.7 cents and would pass 1000
    // below 0.6 cents, so the ceiling leaves room for a much cheaper PXA.
    static MIN_PLAUSIBLE_RATIO = 10;    // PXA per PXS
    static MAX_PLAUSIBLE_RATIO = 100000;

    /**
     * In-memory freshness window for price values. After this many ms,
     * the next get() will refresh from chain instead of returning the
     * cached value. Pure RAM cache — nothing is persisted.
     */
    static FRESHNESS_MS = 60_000;

    // ── Exchange ticker ─────────────────────────────────────────────────────

    /**
     * Where getPXAUSDPrice() reads the PXA market price: the price endpoint of
     * pixa.markets (same API as /api/market, which lists offers and trades but
     * carries no USD figure). CORS is open (`access-control-allow-origin: *`).
     *
     *   url          endpoint returning JSON
     *   path         dot-path to the price inside the response, or a list of
     *                dot-paths tried in order — the first finite value > 0
     *                wins (array indices are plain numbers in a path):
     *                  'anchor.market.usd'  USD actually paid per PXA over the
     *                                       last day of trading, all venues,
     *                                       volume-weighted. THE reference.
     *                  'usd.PIXA'           the API's headline figure. While it
     *                                       reports `anchor.from: "witnesses"`
     *                                       this is Big Mac USD ÷ feed ratio —
     *                                       i.e. PXS pegged to the US Big Mac,
     *                                       which is what PXS is not — so it is
     *                                       only the fallback for a day without
     *                                       a single trade.
     *   quote        currency the price is quoted in. USD/USDT/USDC are taken as
     *                1:1 to USD; any other ISO 4217 code is converted through the
     *                Frankfurter cache, fail-closed (no rate → the read fails and
     *                the stale/placeholder policy applies). A crypto quote (BTC,
     *                ETH) is NOT handled — see _readExchangeTicker().
     *   timeoutMs    abort the read after this long
     *   freshnessMs  RAM cache window for a successful read
     *
     * `url: null` short-circuits to PXA_USD_ANCHOR without a network call.
     */
    static EXCHANGE = {
        url: 'https://pixa.markets/api/prices',
        path: ['anchor.market.usd', 'usd.PIXA'],
        quote: 'USD',
        timeoutMs: 6_000,
        freshnessMs: 60_000,
    };

    // ── FIAT ────────────────────────────────────────────────────────────────

    /** Frankfurter v2 — ECB-sourced FIAT reference rates, no API key. */
    static FRANKFURTER_BASE = 'https://api.frankfurter.dev/v2';
    /** FIAT rates move ~once/day (ECB ≈16:00 CET); a 6h RAM cache is plenty. */
    static FIAT_FRESHNESS_MS = 6 * 60 * 60 * 1000;

    constructor(proxy) {
        this.proxy = proxy;
        this.exchangeEnabled = PricesAPI.EXCHANGE_ENABLED;
        // Seed with the anchor and the design ratio: PXA at 2.5 cents, PXS at
        // the design Big Mac price (6.22). The first paint is already in the
        // right range; the first refresh replaces both with market × feed.
        this._current = {
            pxaUsd: PricesAPI.PXA_USD_ANCHOR,                              // 0.025
            pxsUsd: PricesAPI.PXA_USD_ANCHOR * PricesAPI.DESIGN_RATIO,     // 6.22
            anchor: 'pxa',        // PXA is the USD-anchored side — always
            source: 'design',     // 'design' | 'feed' — where the ratio came from
            ratio: PricesAPI.DESIGN_RATIO,
            feedRatio: null,      // raw PXA-per-PXS from feed, even when rejected
            exchange: 'off',      // 'off' | 'placeholder' | 'live' | 'stale'
            pxaSource: null,      // EXCHANGE.path entry behind a live pxaUsd
            isReal: false,        // true once we've successfully read chain state at least once
            lastUpdated: 0,
        };
        this._inFlight = null;  // shared promise for concurrent get() calls
        // Last market read of PXA/USD: { price, ts, state }. RAM only.
        this._exchange = {
            price: PricesAPI.PXA_USD_ANCHOR,
            ts: 0,
            state: 'placeholder',
            path: null,
        };
        // FIAT rate cache: `${BASE}>${QUOTE}` -> { rate, ts }. RAM only.
        this._fiatCache = new Map();
    }

    /**
     * Get current prices. If a fetch is in flight, returns that promise.
     * If cached values are fresh enough, returns them. Otherwise triggers a
     * refresh from chain.
     */
    async get({ forceRefresh = false } = {}) {
        if (!forceRefresh && this._current.isReal &&
            Date.now() - this._current.lastUpdated < PricesAPI.FRESHNESS_MS) {
            return { ...this._current };
        }
        if (this._inFlight) return this._inFlight;
        this._inFlight = this._refresh();
        try {
            return await this._inFlight;
        } finally {
            this._inFlight = null;
        }
    }

    /**
     * Synchronous read of last-known prices. Returns anchor/design values
     * before the first successful fetch. Use this in hot paths (renders) where
     * waiting on a promise would cause jank; the async get() should be called
     * separately to keep values fresh.
     */
    getSync() {
        return { ...this._current };
    }

    /**
     * Runtime override of EXCHANGE_ENABLED for this instance. Flipping it
     * forces a refresh, so 'prices_updated' fires with PXA read from the other
     * source (anchor ↔ ticker); PXS follows as PXA × ratio in both cases.
     * Useful from the console to exercise the exchange wiring before changing
     * the static default:
     *     await api.prices.setExchangeEnabled(true)
     *
     * @param {boolean} on
     * @returns {Promise<object>} the refreshed snapshot (same shape as get()).
     */
    setExchangeEnabled(on) {
        const next = !!on;
        if (next === this.exchangeEnabled) return this.get();
        this.exchangeEnabled = next;
        // Let a refresh that may already be running with the old mode settle,
        // then force a fresh one.
        const pending = this._inFlight ? this._inFlight.catch(() => {}) : Promise.resolve();
        return pending.then(() => this.get({ forceRefresh: true }));
    }

    /**
     * Price of 1 PXA in USD — the single anchor the token economy hangs off.
     *
     * There is NO fiat on chain. Witnesses publish only the PXS/PXA ratio via
     * feed_publish. To peg that ratio to real purchasing power, each witness
     * prices a Big Mac in its local currency X, converts PXA→X using the
     * market price of PXA, takes the cross-witness median, and trails it over
     * an 84h window. The on-chain result is a pure base/quote ratio — never a
     * dollar — but that computation needs exactly ONE external input: the
     * market price of PXA. This method is that input, and PXS/USD is derived
     * from it in _refresh() as PXA/USD × ratio.
     *
     * Resolution order:
     *   1. fresh RAM cache (EXCHANGE.freshnessMs, unless forceRefresh) → 'live'
     *   2. market switch off, or EXCHANGE.url unset (PXA not listed)  → 'placeholder' (= PXA_USD_ANCHOR)
     *   3. network read via _readExchangeTicker()                     → 'live'
     *   4. read failed, an earlier live read exists                   → 'stale'
     *   5. read failed, nothing earlier                               → 'placeholder' (= PXA_USD_ANCHOR)
     * Never throws. The state is surfaced as `exchange` in the next
     * _refresh() snapshot; the raw read lives in this._exchange.
     *
     * @param {{forceRefresh?: boolean}} [opts]
     * @returns {Promise<number>} USD per 1 PXA (finite, > 0).
     */
    async getPXAUSDPrice({ forceRefresh = false } = {}) {
        const cfg = PricesAPI.EXCHANGE || {};
        const last = this._exchange;
        const fresh = Number(cfg.freshnessMs) > 0 ? Number(cfg.freshnessMs) : 60_000;

        if (!forceRefresh && last.state === 'live' && Date.now() - last.ts < fresh) {
            return last.price;
        }

        if (!this.exchangeEnabled || !cfg.url) {
            // Market leg off, or no endpoint configured: the anchor, no network.
            this._exchange = {
                price: PricesAPI.PXA_USD_ANCHOR,
                ts: Date.now(),
                state: 'placeholder',
                path: null,
            };
            return this._exchange.price;
        }

        try {
            const { price, path } = await this._readExchangeTicker(cfg);
            this._exchange = { price, ts: Date.now(), state: 'live', path };
            return price;
        } catch (e) {
            console.warn('[PricesAPI] exchange read failed:', e.message);
            if (last.state === 'live' || last.state === 'stale') {
                this._exchange = { ...last, state: 'stale' };   // stale-on-error
                return last.price;
            }
            this._exchange = {
                price: PricesAPI.PXA_USD_ANCHOR,
                ts: Date.now(),
                state: 'placeholder',
                path: null,
            };
            return this._exchange.price;
        }
    }

    /**
     * One network read of the configured ticker → USD per 1 PXA. Throws on any
     * problem (HTTP error, timeout, missing/invalid price, unavailable quote
     * conversion); getPXAUSDPrice() owns the fallback policy.
     *
     * Quote leg: USD/USDT/USDC pass through; another fiat (EUR, CHF, …) is
     * divided by the Frankfurter USD→quote rate. A crypto-quoted pair (PXA/BTC,
     * PXA/ETH) is deliberately not handled — Frankfurter has no such rate, so
     * the read fails closed. Add a BTC/USD leg here (or pick a dollar-quoted
     * pair) before pointing EXCHANGE at such a ticker.
     *
     * @param {typeof PricesAPI.EXCHANGE} cfg
     * @returns {Promise<{price: number, path: string}>} USD per 1 PXA and the
     *          cfg.path entry it was read from.
     */
    async _readExchangeTicker(cfg) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 6_000;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const res = await fetch(cfg.url, {
                headers: { accept: 'application/json' },
                signal: controller ? controller.signal : undefined,
            });
            if (!res.ok) throw new Error(`exchange ${res.status}`);
            const body = await res.json();

            // Walk each dot-path ('data.0.last' → body.data[0].last) in order
            // and keep the first usable figure. null / '' / missing are skipped
            // before Number(), which would read the first two as 0 anyway.
            const paths = (Array.isArray(cfg.path) ? cfg.path : [cfg.path])
                .map((p) => String(p || '')).filter(Boolean);
            let price = NaN;
            let path = null;
            for (const candidate of paths) {
                const raw = candidate
                    .split('.')
                    .filter(Boolean)
                    .reduce((node, key) => (node == null ? undefined : node[key]), body);
                if (raw == null || raw === '') continue;
                const n = Number(raw);
                if (Number.isFinite(n) && n > 0) { price = n; path = candidate; break; }
            }
            if (path === null) {
                throw new Error(`no usable price at "${paths.join('", "')}"`);
            }

            const q = String(cfg.quote || 'USD').toUpperCase();
            if (q === 'USD' || q === 'USDT' || q === 'USDC') return { price, path };   // dollar-quoted

            // getFiatRate() degrades to 1 on failure, which would silently read
            // a CHF price as USD — so check the cache it fills instead.
            await this.getFiatRate(q);
            const hit = this._fiatCache.get(`USD>${q}`);
            if (!hit || !(hit.rate > 0)) {
                throw new Error(`no USD>${q} rate to convert the ${q}-quoted price`);
            }
            return { price: price / hit.rate, path };   // hit.rate = units of q per 1 USD
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    async _refresh() {
        // 1. Chain ratio (PXA per PXS) from the witness median feed.
        let feed = null;
        try {
            feed = await this.proxy.globals.getCurrentMedianHistoryPrice();
        } catch (e) {
            console.warn('[PricesAPI] feed read failed:', e.message);
        }

        let feedRatio = null;                    // raw, even when rejected
        let ratio = PricesAPI.DESIGN_RATIO;      // effective
        let source = 'design';

        if (feed && feed.base && feed.quote) {
            const baseAmount  = parseFloat(feed.base)  || 0;  // PXS side
            const quoteAmount = parseFloat(feed.quote) || 0;  // PIXA side
            if (baseAmount > 0 && quoteAmount > 0) {
                feedRatio = quoteAmount / baseAmount;  // PXA per PXS
                if (feedRatio >= PricesAPI.MIN_PLAUSIBLE_RATIO &&
                    feedRatio <= PricesAPI.MAX_PLAUSIBLE_RATIO) {
                    ratio = feedRatio;
                    source = 'feed';
                }
                // else: bootstrap/unset feed — keep DESIGN_RATIO
            }
        }

        // 2. USD anchor — PXA, always; PXS follows:  PXS_USD = PXA_USD × ratio.
        //    With the market switch off getPXAUSDPrice() is the fixed anchor
        //    and never touches the network; with it on, get() already
        //    rate-limits _refresh() to FRESHNESS_MS, so the ticker is read
        //    fresh here — the exchange-level cache is for direct callers.
        let pxaUsd;
        try { pxaUsd = await this.getPXAUSDPrice({ forceRefresh: true }); }
        catch (e) { pxaUsd = PricesAPI.PXA_USD_ANCHOR; }
        if (!Number.isFinite(pxaUsd) || pxaUsd <= 0) pxaUsd = PricesAPI.PXA_USD_ANCHOR;
        const pxsUsd = pxaUsd * ratio;
        const anchor = 'pxa';
        const exchange = this.exchangeEnabled ? this._exchange.state : 'off';
        const pxaSource = (exchange === 'live' || exchange === 'stale')
            ? (this._exchange.path || null) : null;

        const next = {
            pxaUsd,
            pxsUsd,
            anchor,
            source,
            ratio,
            feedRatio,
            exchange,
            pxaSource,
            isReal: feed !== null,  // we talked to chain, even if feed is unset
            lastUpdated: Date.now(),
        };

        const changed = next.pxaUsd    !== this._current.pxaUsd
            || next.pxsUsd    !== this._current.pxsUsd
            || next.anchor    !== this._current.anchor
            || next.source    !== this._current.source
            || next.feedRatio !== this._current.feedRatio
            || next.exchange  !== this._current.exchange;

        this._current = next;

        if (changed && this.proxy.eventEmitter) {
            try { this.proxy.eventEmitter.emit('prices_updated', { ...next }); }
            catch (e) { /* listener error — don't propagate */ }
        }

        return { ...next };
    }

    /**
     * Convert a PXA amount to USD at current rates.
     */
    pxaToUsd(pxa) {
        return (parseFloat(pxa) || 0) * this._current.pxaUsd;
    }

    /**
     * Convert a PXS amount to USD at current rates.
     */
    pxsToUsd(pxs) {
        return (parseFloat(pxs) || 0) * this._current.pxsUsd;
    }

    /**
     * Convert a post's PXS-denominated pending payout to USD.
     * Equivalent to pxsToUsd — alias for intent clarity at call sites.
     */
    payoutToUsd(payout) {
        return this.pxsToUsd(payout);
    }

    // ── FIAT (frankfurter.dev) ──────────────────────────────────────────────
    // Tokens are valued in USD on chain-derived data; the display currency is a
    // pure front-end concern. We fetch ECB reference rates from Frankfurter and
    // convert USD → the user's selected currency at render time. No fiat ever
    // touches the chain.

    /**
     * USD → `quote` rate (units of `quote` per 1 `base`), cached in RAM.
     * Returns 1 for the identity pair. On network failure returns the last
     * cached rate if present, else 1 (degrade to showing the USD figure).
     *
     * @param {string} quote  ISO 4217 code, e.g. "CHF".
     * @param {string} [base] ISO 4217 base, defaults to "USD".
     * @returns {Promise<number>}
     */
    async getFiatRate(quote, base = 'USD') {
        const q = String(quote || '').toUpperCase();
        const b = String(base || 'USD').toUpperCase();
        if (!q || q === b) return 1;

        const key = `${b}>${q}`;
        const hit = this._fiatCache.get(key);
        if (hit && Date.now() - hit.ts < PricesAPI.FIAT_FRESHNESS_MS) return hit.rate;

        try {
            const res = await fetch(`${PricesAPI.FRANKFURTER_BASE}/rate/${b}/${q}`);
            if (!res.ok) throw new Error(`frankfurter ${res.status}`);
            const data = await res.json();           // { base, quote, rate, date }
            const rate = Number(data && data.rate);
            if (!Number.isFinite(rate) || rate <= 0) throw new Error('no rate');
            this._fiatCache.set(key, { rate, ts: Date.now() });
            return rate;
        } catch (e) {
            console.warn('[PricesAPI] fiat rate failed:', e.message);
            return hit ? hit.rate : 1;               // stale-on-error, else identity
        }
    }

    /**
     * Batch prefetch of USD → many quotes in a single Frankfurter call. Warms
     * the cache (so subsequent getFiatRate/usdToFiat are instant) and returns
     * a { CODE: rate } map including the base at 1.
     *
     * @param {string[]} quotes
     * @param {string} [base]
     * @returns {Promise<Object<string, number>>}
     */
    async getFiatRates(quotes, base = 'USD') {
        const b = String(base || 'USD').toUpperCase();
        const list = (quotes || [])
            .map(c => String(c || '').toUpperCase())
            .filter(c => c && c !== b);
        const out = { [b]: 1 };
        if (list.length === 0) return out;

        try {
            const url = `${PricesAPI.FRANKFURTER_BASE}/rates?base=${b}&quotes=${list.join(',')}`;
            const res = await fetch(url);
            if (!res.ok) throw new Error(`frankfurter ${res.status}`);
            const rows = await res.json();           // [{ base, quote, rate, date }, ...]
            for (const row of (Array.isArray(rows) ? rows : [])) {
                const rate = Number(row && row.rate);
                const code = String(row && row.quote || '').toUpperCase();
                if (code && Number.isFinite(rate) && rate > 0) {
                    out[code] = rate;
                    this._fiatCache.set(`${b}>${code}`, { rate, ts: Date.now() });
                }
            }
        } catch (e) {
            console.warn('[PricesAPI] fiat rates failed:', e.message);
        }
        return out;
    }

    /**
     * Synchronous USD → fiat using the RAM cache. Returns the untouched USD
     * amount when the rate isn't cached yet (so renders never block); call
     * getFiatRate()/getFiatRates() to warm the cache first.
     */
    usdToFiat(usd, currency, base = 'USD') {
        const amt = Number(usd) || 0;
        const q = String(currency || '').toUpperCase();
        const b = String(base || 'USD').toUpperCase();
        if (!q || q === b) return amt;
        const hit = this._fiatCache.get(`${b}>${q}`);
        return hit ? amt * hit.rate : amt;
    }

    /** Convert a PXS amount straight to the selected fiat (USD cache must be warm). */
    pxsToFiat(pxs, currency) { return this.usdToFiat(this.pxsToUsd(pxs), currency); }

    /** Convert a PXA amount straight to the selected fiat (USD cache must be warm). */
    pxaToFiat(pxa, currency) { return this.usdToFiat(this.pxaToUsd(pxa), currency); }
}

// ============================================
// Accounts API Group
// ============================================

class AccountsAPI {
    constructor(proxy) { this.proxy = proxy; }

    async getAccounts(accounts, forceRefresh = false) {
        // forceRefresh is retained for API compatibility but has no effect —
        // every call hits the network and returns freshly-sanitized accounts.
        void forceRefresh;

        const normalizedAccounts = accounts.map(acc => normalizeAccount(acc)).filter(acc => acc && acc.length > 0);

        if (normalizedAccounts.length === 0) return [];

        // database.getAccounts(usernames) — documented dpixa method
        let rawAccounts = [];
        try {
            rawAccounts = await this.proxy.client.database.getAccounts(normalizedAccounts);
        } catch (e) {
            console.warn('[AccountsAPI] getAccounts failed:', e.message);
            return [];
        }

        // FAIL-CLOSED: never serve raw, unsanitized account data.
        if (!this.proxy.sanitizationPipeline) {
            console.error('[AccountsAPI] Sanitizer pipeline not available — refusing to serve raw accounts');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeAccountList(rawAccounts, 'AccountsAPI');
    }

    async lookupAccounts(lowerBound, limit = 10) {
        try {
            return await this.proxy.client.call('condenser_api', 'lookup_accounts', [lowerBound, limit]);
        } catch (e) {
            console.warn('[AccountsAPI] lookup_accounts failed:', e.message);
        }
        return [];
    }

    async lookupAccountNames(accounts) {
        try {
            return await this.proxy.client.call('condenser_api', 'lookup_account_names', [accounts]);
        } catch (e) {
            console.warn('[AccountsAPI] lookup_account_names failed:', e.message);
        }
        return [];
    }

    async getAccountCount() {
        try {
            return await this.proxy.client.call('condenser_api', 'get_account_count');
        } catch (e) {
            console.warn('[AccountsAPI] get_account_count failed:', e.message);
        }
        return 0;
    }

    async getAccountHistory(account, from = -1, limit = 100, operationBitmask = null) {
        const normalizedAccount = normalizeAccount(account);

        // HIVE API constraint: start must be >= limit - 1 (start is a reverse index).
        // Use -1 to request the most recent entries. For explicit indices,
        // clamp limit so the constraint is satisfied.
        let safeFrom = from;
        let safeLimit = limit;
        if (safeFrom !== -1 && safeFrom < safeLimit - 1) {
            safeLimit = safeFrom + 1;  // request only as many entries as available from that index
        }

        // database.getAccountHistory(account, from, limit, bitmask?) — documented dpixa method
        try {
            if (operationBitmask) {
                return await this.proxy.client.database.getAccountHistory(normalizedAccount, safeFrom, safeLimit, operationBitmask);
            }
            return await this.proxy.client.database.getAccountHistory(normalizedAccount, safeFrom, safeLimit);
        } catch (e) {
            console.warn('[AccountsAPI] getAccountHistory failed:', e.message);
        }
        return [];
    }

    /**
     * Get account history with full AppBase parameter support, including
     * the optional `include_reversible` flag that pulls operations from
     * the reversible (not-yet-irreversible) block window. Uses the
     * account_history_api namespace directly rather than condenser.
     *
     * @param {object} params
     * @param {string}  params.account
     * @param {number}  [params.start=-1]         Reverse index; -1 = most recent
     * @param {number}  [params.limit=100]        Up to 1000
     * @param {boolean} [params.includeReversible=false]
     * @param {number}  [params.operationFilterLow]  Low 64 bits of op bitmask
     * @param {number}  [params.operationFilterHigh] High 64 bits of op bitmask
     * @returns {Promise<Array>} Raw history entries: [[seq, op], ...]
     */
    async getAccountHistoryFull({
                                    account,
                                    start = -1,
                                    limit = 100,
                                    includeReversible = false,
                                    operationFilterLow = null,
                                    operationFilterHigh = null
                                } = {}) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return [];

        // Same reverse-index safety as getAccountHistory
        let safeFrom = start;
        let safeLimit = limit;
        if (safeFrom !== -1 && safeFrom < safeLimit - 1) {
            safeLimit = safeFrom + 1;
        }

        const params = {
            account: normalizedAccount,
            start: safeFrom,
            limit: safeLimit,
            include_reversible: true
        };
        if (operationFilterLow !== null)  params.operation_filter_low  = operationFilterLow;
        if (operationFilterHigh !== null) params.operation_filter_high = operationFilterHigh;

        try {
            const result = await this.proxy.client.call('account_history_api', 'get_account_history', params);
            return result?.history || [];
        } catch (e) {
            console.warn('[AccountsAPI] get_account_history (appbase) failed:', e.message);
        }
        return [];
    }

    async getAccountReputations(lowerBound = '', limit = 1000) {
        try {
            return await this.proxy.client.call('condenser_api', 'get_account_reputations', [lowerBound, limit]);
        } catch (e) {
            console.warn('[AccountsAPI] get_account_reputations failed:', e.message);
        }
        return [];
    }

    async getAccountNotifications(account, limit = 50) {
        const normalizedAccount = normalizeAccount(account);

        try {
            if (this.proxy.client.pixamind) {
                return await this.proxy.client.pixamind.getAccountNotifications({
                    account: normalizedAccount,
                    limit: limit
                });
            }
        } catch (e) {
            console.warn('[AccountsAPI] pixamind.getAccountNotifications failed:', e.message);
        }
        return [];
    }

    // ── Notification read-state tracking (LacertaDB settingsDb) ──

    /**
     * Lazily initialise the notification_reads collection in settingsDb.
     * @returns {Promise<object>} LacertaDB collection handle
     * @private
     */
    async _notifReadsCollection() {
        if (!this._notifCol) {
            const db = this.proxy.settingsDb;
            this._notifCol = await db.getCollection('notification_reads');
        }
        return this._notifCol;
    }

    /**
     * Get the Set of notification IDs that have been read by the user.
     * Stored per-account in settingsDb → notification_reads collection.
     * @param {string} account
     * @returns {Promise<Set<number>>}
     */
    async getReadNotificationIds(account) {
        const normalizedAccount = normalizeAccount(account);
        try {
            const col = await this._notifReadsCollection();
            const doc = await col.get(`read_${normalizedAccount}`);
            if (doc && Array.isArray(doc.ids)) {
                return new Set(doc.ids);
            }
        } catch (e) {
            // Document doesn't exist yet or collection empty — not an error
        }
        return new Set();
    }

    /**
     * Mark one or more notification IDs as read for the given account.
     * Merges with any previously-read IDs. Keeps only the most recent 500
     * IDs to prevent unbounded growth.
     *
     * Uses LacertaDB's native upsert() for atomic insert-or-update.
     *
     * @param {string} account
     * @param {number[]} notificationIds
     * @returns {Promise<void>}
     */
    async markNotificationsRead(account, notificationIds) {
        const normalizedAccount = normalizeAccount(account);
        if (!Array.isArray(notificationIds) || notificationIds.length === 0) return;

        try {
            const col = await this._notifReadsCollection();
            const docId = `read_${normalizedAccount}`;

            // Merge with existing read IDs
            let existing = [];
            try {
                const doc = await col.get(docId);
                if (doc && Array.isArray(doc.ids)) existing = doc.ids;
            } catch (_) {
                // No existing doc — first write for this account
            }

            const merged = new Set(existing);
            for (const id of notificationIds) merged.add(id);

            // Cap at 500 most recent IDs to prevent unbounded growth
            let ids = Array.from(merged);
            if (ids.length > 500) {
                ids = ids.sort((a, b) => b - a).slice(0, 500);
            }

            const doc = { ids, updated_at: Date.now() };

            await col.upsert(docId, doc);
        } catch (e) {
            console.warn('[AccountsAPI] markNotificationsRead failed:', e.message);
        }
    }

    /**
     * Clear the read-state for an account (useful for debugging or reset).
     * @param {string} account
     * @returns {Promise<void>}
     */
    async clearReadNotifications(account) {
        const normalizedAccount = normalizeAccount(account);
        try {
            const col = await this._notifReadsCollection();
            await col.delete(`read_${normalizedAccount}`);
        } catch (e) {
            console.warn('[AccountsAPI] clearReadNotifications failed:', e.message);
        }
    }

    /**
     * Get escrow details for an account
     * @param {string} from - Escrow from account
     * @param {number} escrowId - Escrow ID
     * @returns {Promise<object|null>}
     */
    async getEscrow(from, escrowId) {
        const normalizedFrom = normalizeAccount(from);
        try {
            return await this.proxy.client.call('condenser_api', 'get_escrow', [normalizedFrom, escrowId]);
        } catch (e) {
            console.warn('[AccountsAPI] get_escrow failed:', e.message);
        }
        return null;
    }

    /**
     * Find recurrent transfers for an account
     * @param {string} account
     * @returns {Promise<object[]>}
     */
    async findRecurrentTransfers(account) {
        const normalizedAccount = normalizeAccount(account);
        try {
            return await this.proxy.client.call('condenser_api', 'find_recurrent_transfers', [normalizedAccount]);
        } catch (e) {
            console.warn('[AccountsAPI] find_recurrent_transfers failed:', e.message);
        }
        return [];
    }

    /**
     * Find proposals (DAO)
     * @param {Array<string|number>} ids - Proposal IDs or creator accounts
     * @param {string} order - 'by_creator', 'by_start_date', 'by_end_date', 'by_total_votes'
     * @param {string} orderDirection - 'ascending' or 'descending'
     * @param {string} status - 'all', 'inactive', 'active', 'expired', 'votable'
     * @param {number} limit - Max results
     * @returns {Promise<object[]>}
     */
    async findProposals(ids = [], order = 'by_total_votes', orderDirection = 'descending', status = 'all', limit = 100) {
        try {
            return await this.proxy.client.call('condenser_api', 'find_proposals', [ids]);
        } catch (e) {
            console.warn('[AccountsAPI] find_proposals failed:', e.message);
        }
        return [];
    }

    /**
     * List proposals (DAO) with sorting/filtering
     * @param {Array} start - Start point for iteration
     * @param {number} limit - Max results
     * @param {string} order - Sort order
     * @param {string} orderDirection - 'ascending' or 'descending'
     * @param {string} status - 'all', 'inactive', 'active', 'expired', 'votable'
     * @returns {Promise<object[]>}
     */
    async listProposals(start = [], limit = 100, order = 'by_total_votes', orderDirection = 'descending', status = 'all') {
        try {
            return await this.proxy.client.call('condenser_api', 'list_proposals', [start, limit, order, orderDirection, status]);
        } catch (e) {
            console.warn('[AccountsAPI] list_proposals failed:', e.message);
        }
        return [];
    }

    /**
     * List votes on proposals
     * @param {Array} start - Start point [proposal_id] or [proposal_id, voter]
     * @param {number} limit - Max results
     * @param {string} order - 'by_voter_proposal' or 'by_proposal_voter'
     * @param {string} orderDirection - 'ascending' or 'descending'
     * @param {string} status - 'all', 'inactive', 'active', 'expired', 'votable'
     * @returns {Promise<object[]>}
     */
    async listProposalVotes(start = [], limit = 100, order = 'by_proposal_voter', orderDirection = 'ascending', status = 'all') {
        try {
            return await this.proxy.client.call('condenser_api', 'list_proposal_votes', [start, limit, order, orderDirection, status]);
        } catch (e) {
            console.warn('[AccountsAPI] list_proposal_votes failed:', e.message);
        }
        return [];
    }
}

// ============================================
// Market API Group
// ============================================

class MarketAPI {
    constructor(proxy) { this.proxy = proxy; }

    async _fetch(label, fetchFn) {
        try {
            return await fetchFn();
        } catch (e) {
            console.warn(`[MarketAPI] ${label} failed:`, e.message);
            return null;
        }
    }

    async getOrderBook(limit = 500) {
        return this._fetch(`order_book_${limit}`,
            () => this.proxy.client.call('condenser_api', 'get_order_book', [limit]));
    }

    async getOpenOrders(account) {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_open_orders', [normalizedAccount]);
    }

    async getTicker() {
        return this._fetch('ticker',
            () => this.proxy.client.call('condenser_api', 'get_ticker'));
    }

    async getTradeHistory(start, end, limit = 1000) {
        return this.proxy.client.call('condenser_api', 'get_trade_history', [start, end, limit]);
    }

    /**
     * The last trades of the internal market, newest first (condenser_api.get_recent_trades).
     * @param {number} [limit] - 1 to 1000
     * @returns {Promise<Array<{date:string, current_pays:string, open_pays:string, taker:string, maker:string}>|null>}
     *          `current_pays` is what the taker paid, `open_pays` what it got
     */
    async getRecentTrades(limit = 20) {
        return this._fetch(`recent_trades_${limit}`,
            () => this.proxy.client.call('condenser_api', 'get_recent_trades', [limit]));
    }

    async getMarketHistory(bucketSeconds, start, end) {
        return this.proxy.client.call('condenser_api', 'get_market_history', [bucketSeconds, start, end]);
    }

    async getMarketHistoryBuckets() {
        return this._fetch('history_buckets',
            () => this.proxy.client.call('condenser_api', 'get_market_history_buckets'));
    }

    /**
     * Get 24h trading volume for the internal market (condenser_api.get_volume).
     * @returns {Promise<{hive_volume:string, hbd_volume:string}|null>}
     */
    async getVolume() {
        return this._fetch('volume_24h',
            () => this.proxy.client.call('condenser_api', 'get_volume'));
    }
}

// ============================================
// Authority API Group
// ============================================

class AuthorityAPI {
    constructor(proxy) { this.proxy = proxy; }

    async getOwnerHistory(account) {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_owner_history', [normalizedAccount]);
    }

    async getRecoveryRequest(account) {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_recovery_request', [normalizedAccount]);
    }

    async getWithdrawRoutes(account, type = 'outgoing') {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_withdraw_routes', [normalizedAccount, type]);
    }

    async getAccountBandwidth(account, type) {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_account_bandwidth', [normalizedAccount, type]);
    }

    async getSavingsWithdrawFrom(account) {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_savings_withdraw_from', [normalizedAccount]);
    }

    async getSavingsWithdrawTo(account) {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_savings_withdraw_to', [normalizedAccount]);
    }

    async verifyAuthority(stx) {
        return this.proxy.client.database.verifyAuthority(stx);
    }
}

// ============================================
// Votes API Group
// ============================================

class VotesAPI {
    constructor(proxy) { this.proxy = proxy; }

    async getActiveVotes(author, permlink) {
        const normalizedAuthor = normalizeAccount(author);
        return this.proxy.client.call('condenser_api', 'get_active_votes', [normalizedAuthor, permlink]);
    }

    /**
     * Wait until hivemind reports the vote as broadcast.
     *
     * A synchronous broadcast returns when hived has the tx in a block, but
     * condenser_api.get_active_votes and every bridge.* call are answered by
     * hivemind, which indexes that block a second or two later (longer on a
     * small or distant node). Re-reading once right after `vote_done` can
     * therefore still show the previous state. This polls until the voter's
     * row carries the expected weight, or gives up.
     *
     * Hivemind keeps the row after a vote removal with `percent: 0` and
     * `rshares: 0` — that row is what a weight-0 broadcast produces, and an
     * absent row is accepted for weight 0 as well (row never created).
     * `percent` arrives as a string from condenser rows.
     *
     * @param {string} voter
     * @param {string} author
     * @param {string} permlink
     * @param {number} weight - the weight that was broadcast (-10000..10000)
     * @param {object} [options]
     * @param {number} [options.tries=10]        - number of reads before giving up
     * @param {number} [options.intervalMs=1000] - delay between reads
     * @returns {Promise<{visible: boolean, vote: (object|null), tries: number}>}
     *   `visible` false means hivemind had not caught up within the budget —
     *   NOT that the vote failed; the chain state is what `vote_done` reported.
     */
    async awaitVoteVisible(voter, author, permlink, weight, options = {}) {
        const { tries = 10, intervalMs = 1000 } = options;
        const normalizedVoter = normalizeAccount(voter);
        const normalizedAuthor = normalizeAccount(author);
        const expected = Number(weight) || 0;

        let vote = null;
        let attempt = 0;
        for (; attempt < tries; attempt++) {
            let rows = null;
            try {
                rows = await this.getActiveVotes(normalizedAuthor, permlink);
            } catch (e) {
                console.warn('[VotesAPI] awaitVoteVisible read failed:', e.message);
            }

            if (Array.isArray(rows)) {
                vote = rows.find(v => v && v.voter === normalizedVoter) || null;
                const percent = vote ? (Number(vote.percent) || 0) : 0;
                if (percent === expected && (vote || expected === 0)) {
                    return { visible: true, vote, tries: attempt + 1 };
                }
            }

            if (attempt < tries - 1) {
                await new Promise(resolve => setTimeout(resolve, intervalMs));
            }
        }
        return { visible: false, vote, tries: attempt };
    }

    async getAccountVotes(account) {
        const normalizedAccount = normalizeAccount(account);
        return this.proxy.client.call('condenser_api', 'get_account_votes', [normalizedAccount]);
    }
}

// ============================================
// Content API Group
// ============================================

// ── Post history (v4.13.0) ──────────────────────────────────────────────
// The fields a version can have changed, as pixamind_content.get_post_history
// names them, and the most versions one read answers.
const POST_HISTORY_FIELDS = Object.freeze(['title', 'body', 'json_metadata']);
const POST_HISTORY_MAX_LIMIT = 100;
const POST_HISTORY_MAX_VERSION = 2147483647;   // the indexer's own bound on `start`

/**
 * One version of a post or a comment, validated field by field — like
 * VALIDATORS and the NFT rows, never spread. null when the row is not one.
 *
 * `title` and `json_metadata` are what sanitizePost() makes of a post's own:
 * a plain string, and a sanitized JSON string. `body`, present when bodies
 * were asked for, is the text the author sent, untouched: two versions are
 * compared character for character, and a sanitized rendering would hide
 * what an edit changed in the markup. It is untrusted; a caller shows it as
 * text (a React text node), and gates a picture in it like any other
 * (inspectImageDataUri).
 *
 * @param {object} raw
 * @param {ContentSanitizer} sanitizer
 * @param {boolean} withBody
 * @returns {object|null}
 */
function sanitizePostVersion(raw, sanitizer, withBody) {
    if (!raw || typeof raw !== 'object') return null;
    const version = raw.version;
    if (!Number.isInteger(version) || version < 1 || version > POST_HISTORY_MAX_VERSION) return null;

    const entry = {
        version,
        block_num: Number.isInteger(raw.block_num) && raw.block_num >= 0 ? raw.block_num : 0,
        timestamp: VALIDATORS.safe_timestamp(raw.timestamp),   // integer ms
        // The HAF operation id: past 2^53, so a string of digits.
        op_id: typeof raw.op_id === 'string' && /^\d{1,24}$/.test(raw.op_id) ? raw.op_id : '',
        created: raw.created === true,
        // null: the indexer does not know the state before this version (the
        // first one it recorded of a post older than the recording).
        changed: Array.isArray(raw.changed)
            ? POST_HISTORY_FIELDS.filter((field) => raw.changed.includes(field))
            : null,
        title: sanitizer.safeString(typeof raw.title === 'string' ? raw.title : '', 256),
        json_metadata: sanitizer.safeJson(raw.json_metadata || '{}'),
    };
    if (withBody) entry.body = typeof raw.body === 'string' ? raw.body : '';
    return entry;
}

/**
 * What a node's refusal says, wherever dpixa left it: its message, and the
 * indexer's own reason, which dpixa keeps under jse_info only ("Post a/b does
 * not exist", "unknown method: …").
 */
function rpcRefusalText(e) {
    const reason = e && e.jse_info && e.jse_info.extension
        && typeof e.jse_info.extension.assertion_expression === 'string'
        ? e.jse_info.extension.assertion_expression : '';
    return `${(e && e.message) || ''} ${reason}`;
}

class ContentAPI {
    constructor(proxy) { this.proxy = proxy; }

    /**
     * Every version of a post or a comment the indexer recorded, oldest
     * first: the creation, then each edit (pixamind_content.get_post_history).
     *
     * A version is the content as it stood after one `comment` operation, in
     * full — { version, block_num, timestamp, op_id, created, changed, title,
     * json_metadata, body? }:
     *   - `version` counts from 1; `created` is true for the creation;
     *   - `timestamp` is integer ms (the first and the last match the post's
     *     `created` and `last_update`), `op_id` the operation's id in HAF;
     *   - `changed` lists what differs from the version before ('title',
     *     'body', 'json_metadata'; all three for the creation, none for an
     *     edit that changed nothing), or is null when the indexer does not
     *     know the version before;
     *   - `title` and `json_metadata` are sanitized as a post's are; `body`
     *     is the author's text as sent — untrusted: show it as text.
     *
     * `total` counts every version, whatever the page; `complete` is false
     * when the history does not start with the creation (a post older than
     * the recording, on a node that was not backfilled). The last version is
     * what getContent() serves. A post whose history was never recorded
     * answers no version at all.
     *
     * Bodies are what weighs — an artwork is its body, up to a megabyte per
     * version: list the versions with `bodies: false`, then read the one or
     * two versions on screen with their bodies.
     *
     * @param {string} author
     * @param {string} permlink
     * @param {object} [options]
     * @param {number}  [options.start=1]     first version to answer
     * @param {number}  [options.limit=20]    1 to 100
     * @param {boolean} [options.bodies=true] false leaves the bodies out
     * @returns {Promise<{author: string, permlink: string, total: number, complete: boolean, versions: object[]}>}
     * @throws {PixaAPIError} NOT_SUPPORTED — the node (or the dpixa in use)
     *         serves no history; NOT_FOUND — no such post, or it was deleted
     *         from the chain; HISTORY_UNAVAILABLE — the node could not be
     *         read (the error it answered is in `data.cause`)
     */
    async getPostHistory(author, permlink, options = {}) {
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor || VALIDATORS.safe_username_js(normalizedAuthor) !== normalizedAuthor) {
            throw new PixaAPIError('Invalid author', 'INVALID_ACCOUNT', { author });
        }
        if (typeof permlink !== 'string' || VALIDATORS.safe_permlink(permlink) !== permlink) {
            throw new PixaAPIError('Invalid permlink', 'INVALID_PARAMS', { permlink });
        }
        // FAIL-CLOSED, as getContent(): titles and metadata leave sanitized.
        const sanitizer = this.proxy.sanitizationPipeline?.sanitizer;
        if (!sanitizer) throw new PixaAPIError('Content sanitizer not ready', 'SANITIZER_NOT_READY');

        const indexer = this.proxy.client?.pixamind;
        if (!indexer || typeof indexer.getPostHistory !== 'function') {
            throw new PixaAPIError('The history of a post needs @pixagram/dpixa 1.8.0 or later', 'NOT_SUPPORTED');
        }

        const withBodies = options.bodies !== false;
        const query = {
            start: Math.max(1, Math.min(POST_HISTORY_MAX_VERSION, parseInt(options.start, 10) || 1)),
            limit: Math.max(1, Math.min(POST_HISTORY_MAX_LIMIT, parseInt(options.limit, 10) || 20)),
            bodies: withBodies,
        };

        let raw;
        try {
            raw = await indexer.getPostHistory(normalizedAuthor, permlink, query);
        } catch (e) {
            const said = rpcRefusalText(e);
            if (/does not exist|was deleted/i.test(said)) {
                throw new PixaAPIError('This post does not exist', 'NOT_FOUND', { author: normalizedAuthor, permlink });
            }
            if (/unknown method|could not find (api|method)|method not found/i.test(said)) {
                throw new PixaAPIError('This node does not serve the history of posts', 'NOT_SUPPORTED');
            }
            console.warn('[ContentAPI] get_post_history failed:', (e && e.message) || e);
            throw new PixaAPIError('The history of this post could not be read', 'HISTORY_UNAVAILABLE',
                { author: normalizedAuthor, permlink, cause: said.trim(), transport: isTransportError(e) });
        }

        // Only what was asked for leaves: the versions of the page, each once
        // (a caller pages on their numbers).
        const rows = raw && Array.isArray(raw.versions) ? raw.versions.slice(0, query.limit) : [];
        const end = query.start + query.limit;
        const byNumber = new Map();
        for (const row of rows) {
            try {
                const entry = sanitizePostVersion(row, sanitizer, withBodies);
                if (!entry || entry.version < query.start || entry.version >= end) continue;
                if (!byNumber.has(entry.version)) byNumber.set(entry.version, entry);
            } catch (e) {
                console.warn('[ContentAPI] Failed to sanitize a version, skipping:', row?.version, e.message || e);
            }
        }
        const versions = Array.from(byNumber.values()).sort((a, b) => a.version - b.version);

        const total = Number.isInteger(raw?.total) && raw.total >= 0 ? Math.min(raw.total, POST_HISTORY_MAX_VERSION) : 0;
        return {
            author: normalizedAuthor,
            permlink,
            total: Math.max(total, versions.length ? versions[versions.length - 1].version : 0),
            complete: raw?.complete === true,
            versions,
        };
    }

    /**
     * Fetch a post or comment from the chain.
     *
     * @param {string}  author              Account name (with or without leading @)
     * @param {string}  permlink            Post/comment permlink
     * @param {object}  [options]
     * @param {boolean} [options.raw=false] If true, bypass sanitization and
     *                                      return the raw `condenser_api.get_content`
     *                                      payload exactly as the chain emits it
     *                                      (json_metadata still a JSON string, no
     *                                      _entity_type annotations, etc.).
     * @returns {Promise<object|null>}
     */
    async getContent(author, permlink, options = {}) {
        const { raw: rawMode = false } = options;
        const normalizedAuthor = normalizeAccount(author);

        // ── RAW MODE ──────────────────────────────────────────────────────
        // Bypass the sanitization pipeline. Return the chain payload verbatim.
        // Used by internal tooling (Data Inspector) that needs to see the
        // un-massaged shape of the post.
        if (rawMode) {
            try {
                const rawData = await this.proxy.client.call(
                    'condenser_api', 'get_content', [normalizedAuthor, permlink]
                );
                if (!rawData || !rawData.author) return null;
                return rawData;
            } catch (e) {
                console.warn('[ContentAPI] get_content (raw) failed:', e.message);
                return null;
            }
        }

        // ── DEFAULT PATH ──────────────────────────────────────────────────
        let raw = null;
        try {
            raw = await this.proxy.client.call('condenser_api', 'get_content', [normalizedAuthor, permlink]);
        } catch (e) {
            console.warn('[ContentAPI] get_content failed:', e.message);
            return null;
        }

        if (!raw || !raw.author) return null;

        // FAIL-CLOSED: never return raw, unsanitized data.
        if (!this.proxy.sanitizationPipeline) {
            console.error('[ContentAPI] Sanitizer pipeline not available — refusing to serve raw content');
            return null;
        }

        try {
            return this.proxy.sanitizationPipeline.sanitizeContent(raw) || null;
        } catch (e) {
            console.warn('[ContentAPI] Failed to sanitize content:', raw?.author, raw?.permlink, e.message || e);
            return null;
        }
    }

    async getContentReplies(author, permlink) {
        const normalizedAuthor = normalizeAccount(author);

        let rawReplies = [];
        try {
            rawReplies = await this.proxy.client.call('condenser_api', 'get_content_replies', [normalizedAuthor, permlink]);
        } catch (e) {
            console.warn('[ContentAPI] get_content_replies failed:', e.message);
            return [];
        }

        if (!rawReplies || !Array.isArray(rawReplies)) return [];

        if (!this.proxy.sanitizationPipeline) {
            console.error('[ContentAPI] Sanitizer pipeline not available — refusing to serve raw replies');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeCommentList(rawReplies, 'ContentAPI');
    }

    async getDiscussionsByAuthorBeforeDate(author, startPermlink, beforeDate, limit = 10) {
        const normalizedAuthor = normalizeAccount(author);

        let rawResults = null;
        try {
            rawResults = await this.proxy.client.call(
                'condenser_api', 'get_discussions_by_author_before_date',
                [normalizedAuthor, startPermlink, beforeDate, limit]
            );
        } catch (e) {
            console.warn('[ContentAPI] get_discussions_by_author_before_date failed:', e.message);
            return [];
        }

        if (!rawResults || !Array.isArray(rawResults) || rawResults.length === 0) return [];

        if (!this.proxy.sanitizationPipeline) {
            console.error('[ContentAPI] Sanitizer pipeline not available — refusing raw content');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeContentList(rawResults, 'ContentAPI');
    }

    async getRepliesByLastUpdate(author, startPermlink = '', limit = 10) {
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor) return [];

        let rawResults = null;
        try {
            // Use condenser_api.get_replies_by_last_update to fetch replies TO the user,
            // not getDiscussions('comments') which fetches comments BY the user.
            rawResults = await this.proxy.client.call(
                'condenser_api',
                'get_replies_by_last_update',
                [normalizedAuthor, startPermlink, limit]
            );
        } catch (e) {
            console.warn('[ContentAPI] getRepliesByLastUpdate failed:', e.message);
            return [];
        }

        if (!rawResults || !Array.isArray(rawResults) || rawResults.length === 0) return [];

        if (!this.proxy.sanitizationPipeline) {
            console.error('[ContentAPI] Sanitizer pipeline not available — refusing raw replies');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeCommentList(rawResults, 'ContentAPI');
    }

    /**
     * Internal: Fetch discussions and sanitize. Shared by
     * getDiscussionsByComments, getDiscussionsByBlog, getDiscussionsByFeed.
     * @private
     */
    async _fetchDiscussions(sort, query) {
        const normalizedTag = normalizeAccount(query.tag || '');
        if (!normalizedTag) return [];

        const limit = parseInt(query.limit, 10) || 20;

        // dpixa passes the query object through to condenser_api.get_discussions_by_${sort}
        // get_discussions_by_comments does NOT accept "tag" — it uses start_author
        // get_discussions_by_blog / get_discussions_by_feed use "tag" as the username
        const q = { limit };
        if (sort === 'comments') {
            q.start_author = normalizedTag;
            if (query.start_permlink) q.start_permlink = query.start_permlink;
        } else {
            q.tag = normalizedTag;
            if (query.start_author) q.start_author = query.start_author;
            if (query.start_permlink) q.start_permlink = query.start_permlink;
        }

        let rawResults = null;
        try {
            rawResults = await this.proxy.client.database.getDiscussions(sort, q);
        } catch (e) {
            console.warn(`[ContentAPI] getDiscussions(${sort}) failed:`, e.message);
            return [];
        }

        if (!rawResults || !Array.isArray(rawResults)) return [];

        if (!this.proxy.sanitizationPipeline) {
            console.error('[ContentAPI] Sanitizer pipeline not available — refusing to serve raw content');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeContentList(rawResults, 'ContentAPI');
    }

    async getDiscussionsByComments(query) {
        const author = query.start_author || query.tag || '';
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor) return [];

        const q = {
            tag: normalizedAuthor,
            limit: parseInt(query.limit, 10) || 20
        };
        // Only include pagination cursor if both fields are present
        if (query.start_author) q.start_author = query.start_author;
        if (query.start_permlink) q.start_permlink = query.start_permlink;

        return this._fetchDiscussions('comments', q);
    }

    async getDiscussionsByBlog(query) {
        return this._fetchDiscussions('blog', query);
    }

    async getDiscussionsByFeed(query) {
        return this._fetchDiscussions('feed', query);
    }

    async getAccountPosts(account, sort = 'blog', limit = 20, options = {}) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return [];

        const q = {
            tag: normalizedAccount,
            limit: parseInt(limit, 10) || 20
        };
        if (options.start_author) q.start_author = options.start_author;
        if (options.start_permlink) q.start_permlink = options.start_permlink;

        return this._fetchDiscussions(sort, q);
    }

    async getState(path) {
        return this.proxy.client.database.getState(path);
    }
}

// ============================================
// Witnesses API Group
// ============================================

class WitnessesAPI {
    constructor(proxy) { this.proxy = proxy; }

    async _fetch(label, fetchFn) {
        try {
            return await fetchFn();
        } catch (e) {
            console.warn(`[WitnessesAPI] ${label} failed:`, e.message);
            return null;
        }
    }

    async getWitnessByAccount(account) {
        const normalizedAccount = normalizeAccount(account);
        return this._fetch(`by_account_${normalizedAccount}`,
            () => this.proxy.client.call('condenser_api', 'get_witness_by_account', [normalizedAccount]));
    }

    async getWitnessesByVote(from, limit = 100) {
        return this._fetch(`by_vote_${from}_${limit}`,
            () => this.proxy.client.call('condenser_api', 'get_witnesses_by_vote', [from, limit]));
    }

    async lookupWitnessAccounts(lowerBound, limit = 100) {
        return this._fetch(`lookup_${lowerBound}_${limit}`,
            () => this.proxy.client.call('condenser_api', 'lookup_witness_accounts', [lowerBound, limit]));
    }

    async getWitnessCount() {
        return this._fetch('count',
            () => this.proxy.client.call('condenser_api', 'get_witness_count'));
    }

    async getActiveWitnesses() {
        return this._fetch('active',
            () => this.proxy.client.call('condenser_api', 'get_active_witnesses'));
    }

    async getWitnessSchedule() {
        return this._fetch('schedule',
            () => this.proxy.client.call('condenser_api', 'get_witness_schedule'));
    }

    /**
     * List witnesses with full records (database_api.list_witnesses).
     * Unlike lookup_witness_accounts (names only), this returns the full
     * witness object: props, signing_key, votes, schedule fields, etc.
     *
     * @param {object}  [params]
     * @param {string|Array} [params.start='']  Shape depends on order:
     *        - 'by_name'          : string account name
     *        - 'by_vote_name'     : [votes:string|number, account:string]
     *        - 'by_schedule_time' : [virtual_scheduled_time:string, account:string]
     * @param {number}  [params.limit=100]      Up to 1000
     * @param {string}  [params.order='by_vote_name']  'by_name' | 'by_vote_name' | 'by_schedule_time'
     * @returns {Promise<object[]>} Array of full witness records
     */
    async listWitnesses({ start = '', limit = 100, order = 'by_vote_name' } = {}) {
        return this._fetch(`list_${order}`, async () => {
            const result = await this.proxy.client.call('database_api', 'list_witnesses', {
                start, limit, order
            });
            return result?.witnesses || [];
        });
    }

    /**
     * List witness votes (database_api.list_witness_votes).
     *
     * @param {object} [params]
     * @param {Array}  [params.start=['','']]
     *        - 'by_account_witness' : [account:string, witness:string]
     *        - 'by_witness_account' : [witness:string, account:string]
     * @param {number} [params.limit=100]   Up to 1000
     * @param {string} [params.order='by_account_witness']
     * @returns {Promise<Array<{id:number, witness:string, account:string}>>}
     */
    async listWitnessVotes({ start = ['', ''], limit = 100, order = 'by_account_witness' } = {}) {
        return this._fetch(`votes_${order}`, async () => {
            const result = await this.proxy.client.call('database_api', 'list_witness_votes', {
                start, limit, order
            });
            return result?.votes || [];
        });
    }

    /**
     * Find witnesses by exact owner names (database_api.find_witnesses).
     * Returns full witness records for each matching owner.
     * @param {string[]} owners - Witness account names
     * @returns {Promise<object[]>}
     */
    async findWitnesses(owners = []) {
        if (!Array.isArray(owners) || owners.length === 0) return [];
        const normalized = owners.map(normalizeAccount).filter(Boolean);
        if (!normalized.length) return [];
        return this._fetch(`find_${normalized.join(',')}`, async () => {
            const result = await this.proxy.client.call('database_api', 'find_witnesses', {
                owners: normalized
            });
            return result?.witnesses || [];
        });
    }
}

// ============================================
// Follow API Group
// ============================================

class FollowAPI {
    constructor(proxy) { this.proxy = proxy; }

    async _fetch(label, fetchFn) {
        try {
            return await fetchFn();
        } catch (e) {
            console.warn(`[FollowAPI] ${label} failed:`, e.message);
            return null;
        }
    }

    async getFollowers(account, startFollower = null, type = 'blog', limit = 100) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return [];
        const safeLimit = parseInt(limit, 10) || 100;
        return await this._fetch(`followers_${normalizedAccount}`,
            () => this.proxy.client.call('condenser_api', 'get_followers', [normalizedAccount, startFollower, type, safeLimit])) || [];
    }

    async getFollowing(account, startFollowing = null, type = 'blog', limit = 100) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return [];
        const safeLimit = parseInt(limit, 10) || 100;
        return await this._fetch(`following_${normalizedAccount}`,
            () => this.proxy.client.call('condenser_api', 'get_following', [normalizedAccount, startFollowing, type, safeLimit])) || [];
    }

    async getFollowCount(account) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return { account: account || '', follower_count: 0, following_count: 0 };

        const result = await this._fetch(`follow_count_${normalizedAccount}`, async () => {
            const r = await this.proxy.client.call('condenser_api', 'get_follow_count', [normalizedAccount]);
            if (r) return { account: normalizedAccount, follower_count: r.follower_count || 0, following_count: r.following_count || 0 };
            return null;
        });
        return result || { account: normalizedAccount, follower_count: 0, following_count: 0 };
    }

    async getFeedEntries(account, startEntryId = 0, limit = 10) {
        const normalizedAccount = normalizeAccount(account);
        return await this._fetch(`feed_entries_${normalizedAccount}`,
            () => this.proxy.client.call('condenser_api', 'get_feed_entries', [normalizedAccount, startEntryId, limit])) || [];
    }

    async getBlogEntries(account, startEntryId = 0, limit = 10) {
        const normalizedAccount = normalizeAccount(account);
        return await this._fetch(`blog_entries_${normalizedAccount}`,
            () => this.proxy.client.call('condenser_api', 'get_blog_entries', [normalizedAccount, startEntryId, limit])) || [];
    }

    async getRebloggedBy(author, permlink) {
        const normalizedAuthor = normalizeAccount(author);
        return await this._fetch(`reblogged_by_${normalizedAuthor}_${permlink}`,
            () => this.proxy.client.call('condenser_api', 'get_reblogged_by', [normalizedAuthor, permlink])) || [];
    }

    async getBlogAuthors(account) {
        const normalizedAccount = normalizeAccount(account);
        return await this._fetch(`blog_authors_${normalizedAccount}`,
            () => this.proxy.client.call('condenser_api', 'get_blog_authors', [normalizedAccount])) || [];
    }

    async getSubscriptions(account) {
        const normalizedAccount = normalizeAccount(account);

        // pixamind.listAllSubscriptions({account}) — documented dpixa method
        try {
            return await this.proxy.client.pixamind.listAllSubscriptions({ account: normalizedAccount });
        } catch (e) {
            console.warn('[FollowAPI] listAllSubscriptions failed:', e.message);
        }
        return [];
    }
}

// ============================================
// Broadcast API Group
// ============================================

/**
 * Canonical results of a vote attempt, returned by {@link BroadcastAPI#vote}.
 *
 * These let callers update optimistic UI from what *actually* happened rather
 * than from the weight they optimistically guessed before the (optional)
 * weight-adjustment dialog — which the user can cancel, re-sign, or drag to 0:
 *
 *   NOTHING    — the user dismissed the weight dialog; nothing was broadcast.
 *   POSITIVE   — an upvote was broadcast   (final weight  > 0).
 *   NEGATIVE   — a downvote was broadcast  (final weight  < 0).
 *   WITHDRAWAL — the vote was cleared      (final weight === 0).
 *
 * @readonly
 * @enum {string}
 */
const VOTE_OUTCOME = Object.freeze({
    NOTHING: 'nothing',
    POSITIVE: 'positive',
    NEGATIVE: 'negative',
    WITHDRAWAL: 'withdrawal',
});

/**
 * Classify a *broadcast* vote weight into a {@link VOTE_OUTCOME}.
 * (Cancellation is handled separately — it never reaches here.)
 * @param {number} weight - The weight that was actually broadcast.
 * @returns {string} One of VOTE_OUTCOME.POSITIVE | NEGATIVE | WITHDRAWAL.
 */
function classifyVoteOutcome(weight) {
    const w = Number(weight) || 0;
    if (w > 0) return VOTE_OUTCOME.POSITIVE;
    if (w < 0) return VOTE_OUTCOME.NEGATIVE;
    return VOTE_OUTCOME.WITHDRAWAL;
}

// ════════════════════════════════════════════════════════════════════════════
// Content-edit body patching (diff-match-patch wire format)
//
// HIVE-style edits re-broadcast the `comment` op with the same permlink and
// parent. The chain's comment_evaluator first tries to parse the new body as
// a diff-match-patch patch text; when it parses, the patch is applied to the
// stored body, otherwise the body is replaced verbatim. Sending a patch is a
// pure bandwidth optimization (the canonical pattern from
// https://developers.hive.io/tutorials-javascript/edit_content_patching.html)
// — sending the full body is always equally correct.
//
// We generate a single-hunk patch (common prefix / changed middle / common
// suffix, 4-char context margins) that is byte-compatible with Google's
// diff_match_patch `patch_toText` output, so the node's C++ patch_fromText /
// patch_apply pair consumes it exactly like a condenser-produced patch.
//
// SAFETY RAILS — the evaluator stores the *patch text itself* as the body if
// anything about it confuses the parser mid-apply, so we only ever emit a
// patch when it is provably safe, and fall back to the full body otherwise:
//   1. Surrogate pairs (emoji & other astral chars) make JS UTF-16 offsets
//      diverge from the node's wide-char offsets → no patch, full body.
//   2. A body that itself starts like a patch header would be (mis)parsed by
//      the chain → never patch *onto* such content.
//   3. The generated patch must round-trip locally (apply back to oldText
//      and yield newText) before it is allowed out the door.
//   4. The patch must actually be smaller than the new body.
// ════════════════════════════════════════════════════════════════════════════

/** Percent-encode one diff line the way dmp's patch_toText does. @private */
function _dmpEncodeLine(text) {
    // encodeURI keeps most punctuation readable and encodes '\n' as %0A so
    // every diff stays on its own line; dmp then restores literal spaces.
    return encodeURI(text).replace(/%20/g, ' ');
}

/** Format dmp patch header coordinates (JS dmp patch_obj.toString rules). @private */
function _dmpCoords(start, length) {
    if (length === 0) return start + ',0';      // start is 0-based when empty
    if (length === 1) return String(start + 1); // 1-based, length omitted
    return (start + 1) + ',' + length;          // 1-based + explicit length
}

/**
 * Build a diff-match-patch wire-format patch transforming oldText → newText.
 *
 * Returns `null` whenever a patch cannot be *guaranteed* safe (identical
 * texts, astral characters, patch-looking source body, or any internal
 * inconsistency) — callers must then send the full body instead.
 *
 * @param {string} oldText - The exact current on-chain body.
 * @param {string} newText - The desired new body.
 * @returns {string|null} dmp patch text, or null to request full-body mode.
 * @private
 */
function makeContentEditPatch(oldText, newText) {
    if (typeof oldText !== 'string' || typeof newText !== 'string') return null;
    if (oldText === newText) return null;
    if (oldText.length === 0) return null; // creation-like replace → full body

    // Rail 1 — UTF-16 surrogate pairs shift offsets vs the node's wide chars.
    if (/[\uD800-\uDFFF]/.test(oldText) || /[\uD800-\uDFFF]/.test(newText)) return null;
    // Rail 2 — the evaluator would already be treating this body as a patch.
    if (/^@@ -\d/.test(oldText)) return null;

    try {
        // Common prefix
        let p = 0;
        const maxP = Math.min(oldText.length, newText.length);
        while (p < maxP && oldText.charCodeAt(p) === newText.charCodeAt(p)) p++;
        // Common suffix (never overlapping the prefix)
        let s = 0;
        const maxS = Math.min(oldText.length, newText.length) - p;
        while (s < maxS && oldText.charCodeAt(oldText.length - 1 - s) === newText.charCodeAt(newText.length - 1 - s)) s++;

        const removed = oldText.slice(p, oldText.length - s);
        const inserted = newText.slice(p, newText.length - s);

        // Rail 3 — algebraic round-trip: prefix + inserted + suffix === newText.
        if (oldText.slice(0, p) + inserted + oldText.slice(oldText.length - s) !== newText) return null;

        const MARGIN = 4; // dmp Patch_Margin default
        const preStart = Math.max(0, p - MARGIN);
        const pre = oldText.slice(preStart, p);
        const postEnd = Math.min(oldText.length, (oldText.length - s) + MARGIN);
        const post = oldText.slice(oldText.length - s, postEnd);

        const start1 = preStart; // identical in both texts (inside the shared prefix)
        const start2 = preStart;
        const length1 = pre.length + removed.length + post.length;
        const length2 = pre.length + inserted.length + post.length;

        const out = ['@@ -' + _dmpCoords(start1, length1) + ' +' + _dmpCoords(start2, length2) + ' @@\n'];
        if (pre)      out.push(' ' + _dmpEncodeLine(pre) + '\n');
        if (removed)  out.push('-' + _dmpEncodeLine(removed) + '\n');
        if (inserted) out.push('+' + _dmpEncodeLine(inserted) + '\n');
        if (post)     out.push(' ' + _dmpEncodeLine(post) + '\n');
        const patch = out.join('');

        // Rail 3b — the encoded lines must decode back to the exact segments
        // (decodeURI is what both the JS and C++ patch_fromText use).
        if (decodeURI(_dmpEncodeLine(removed)) !== removed) return null;
        if (decodeURI(_dmpEncodeLine(inserted)) !== inserted) return null;

        return patch;
    } catch (_) {
        return null; // e.g. encodeURI on a lone surrogate — full body instead
    }
}

/**
 * Recurrence and executions sent with the recurrent_transfer that CANCELS a
 * schedule (see BroadcastAPI#cancelRecurrentTransfer).
 *
 * The cancel is the amount 0; the evaluator then deletes the schedule without
 * reading these two fields. They still have to pass the operation's protocol
 * validation, which runs first and does read them:
 *   - executions ≥ 1 on Pixa ("Executions must be at least 1"), ≥ 2 on
 *     upstream Hive — 2 satisfies both;
 *   - recurrence ≥ HIVE_MIN_RECURRENT_TRANSFERS_RECURRENCE (24 h on Pixa);
 *   - executions × recurrence / 24 ≤ HIVE_MAX_RECURRENT_TRANSFER_END_DATE
 *     (730 days on Pixa) — 2 × 24 h is 2 days.
 * Fixed values rather than the schedule's own, so they validate whatever the
 * schedule looked like. (Limits read from the live node's get_config, Oct 2026.)
 */
const RECURRENT_TRANSFER_CANCEL = Object.freeze({ recurrence: 24, executions: 2 });

/**
 * How long a limit order without a date of its own stays in the book. The
 * chain takes 28 days at most (HIVE_MAX_LIMIT_ORDER_EXPIRATION), counted from
 * its head block, which is a few seconds old: 28 days from now is too long.
 */
const LIMIT_ORDER_LIFETIME_MS = 27 * 24 * 60 * 60 * 1000;

// ============================================
// Reward beneficiary (v4.9.0)
// ============================================
// A comment that a transaction creates pays REWARD_BENEFICIARY (@rex at its
// weight, utils/constants.js). PixaProxyAPI#_withRewardBeneficiary finds out
// which of a bundle's comments are new and hands them to
// applyRewardBeneficiary().

/**
 * The payout options a new comment has on Pixa, as a fresh post reads back
 * (database_api.get_comment_pending_payouts, Nov 2026). The comment_options
 * that carries the beneficiary repeats them, so it changes nothing else —
 * and passes the evaluator, which refuses a higher payout ceiling or PXS
 * percent than the comment has, and votes or curation turned back on.
 * `percent_pxs`, not Hive's `percent_hbd`: the name dpixa serializes and the
 * node reads.
 */
const NEW_COMMENT_PAYOUT = Object.freeze({
    max_accepted_payout: '1000000.000 PXS',
    percent_pxs: 10000,
    allow_votes: true,
    allow_curation_rewards: true,
});

/** "author/permlink": one comment, whatever case or "@" the author came with. */
function commentKey(author, permlink) {
    return (normalizeAccount(author) || '') + '/' + String(permlink ?? '');
}

/** The data of a `comment_options` operation tuple, else null. */
function commentOptionsData(entry) {
    return Array.isArray(entry) && entry[0] === 'comment_options' && entry[1] && typeof entry[1] === 'object'
        ? entry[1] : null;
}

/**
 * Index of the beneficiaries extension among a comment_options' extensions —
 * `[0, { beneficiaries: [...] }]`, the static-variant form dpixa serializes
 * and condenser_api reads — or -1.
 */
function beneficiariesExtensionIndex(options) {
    const extensions = Array.isArray(options?.extensions) ? options.extensions : [];
    return extensions.findIndex((e) => Array.isArray(e) && e[0] === 0 && Array.isArray(e[1]?.beneficiaries));
}

/**
 * `beneficiaries` with the reward beneficiary's share in it (a larger share
 * already given to that account is kept), sorted by account: the chain
 * refuses any other order ("Benficiaries must be specified in sorted order
 * (account ascending)"; byte order, which for account names is JS string
 * order — localeCompare is not).
 */
function withRewardShare(beneficiaries) {
    const { account, weight } = REWARD_BENEFICIARY;
    let share = weight;
    const out = [];
    for (const b of Array.isArray(beneficiaries) ? beneficiaries : []) {
        if (normalizeAccount(b?.account) === account) share = Math.max(share, Number(b.weight) || 0);
        else out.push(b);
    }
    out.push({ account, weight: share });
    return out.sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : 0));
}

/** comment_options data with the reward share in its beneficiaries extension (added when it has none). */
function withRewardExtension(options) {
    const extensions = Array.isArray(options.extensions) ? [...options.extensions] : [];
    const at = beneficiariesExtensionIndex(options);
    if (at < 0) extensions.push([0, { beneficiaries: withRewardShare([]) }]);
    else extensions[at] = [0, { ...extensions[at][1], beneficiaries: withRewardShare(extensions[at][1].beneficiaries) }];
    return { ...options, extensions };
}

/**
 * `operations` with the reward beneficiary wherever the bundle sets
 * beneficiaries or creates a comment:
 *   - a comment_options that sets beneficiaries gets the share merged in;
 *   - a comment created here that has comment_options of its own in the
 *     bundle, none setting beneficiaries, gets the extension in the first of
 *     them (a second comment_options could not repeat the defaults: the
 *     caller's may have lowered the payout ceiling or the PXS percent);
 *   - a comment created here without any is followed by one: the defaults
 *     (NEW_COMMENT_PAYOUT) and the beneficiary.
 * Idempotent; the caller's operation objects are not modified.
 *
 * @param {Array<[string, object]>} operations
 * @param {Set<string>} created — commentKey()s of the bundle's `comment`
 *        operations that are not on chain yet
 * @returns {Array<[string, object]>}
 */
function applyRewardBeneficiary(operations, created) {
    const optioned = new Set();  // comments the bundle has a comment_options for
    const covered = new Set();   // comments whose beneficiaries the bundle sets
    for (const entry of operations) {
        const options = commentOptionsData(entry);
        if (!options) continue;
        const key = commentKey(options.author, options.permlink);
        optioned.add(key);
        if (beneficiariesExtensionIndex(options) >= 0) covered.add(key);
    }

    const out = [];
    for (const entry of operations) {
        const options = commentOptionsData(entry);
        if (options) {
            const key = commentKey(options.author, options.permlink);
            if (beneficiariesExtensionIndex(options) >= 0 || (created.has(key) && !covered.has(key))) {
                covered.add(key);
                out.push(['comment_options', withRewardExtension(options)]);
            } else {
                out.push(entry);
            }
            continue;
        }
        out.push(entry);
        const comment = Array.isArray(entry) && entry[0] === 'comment' && entry[1] && typeof entry[1] === 'object'
            ? entry[1] : null;
        if (!comment) continue;
        const key = commentKey(comment.author, comment.permlink);
        if (!created.has(key) || optioned.has(key) || covered.has(key)) continue;
        covered.add(key);
        out.push(['comment_options', {
            author: comment.author,
            permlink: comment.permlink,
            max_accepted_payout: translateAssetToChain(NEW_COMMENT_PAYOUT.max_accepted_payout),
            percent_pxs: NEW_COMMENT_PAYOUT.percent_pxs,
            allow_votes: NEW_COMMENT_PAYOUT.allow_votes,
            allow_curation_rewards: NEW_COMMENT_PAYOUT.allow_curation_rewards,
            extensions: [[0, { beneficiaries: withRewardShare([]) }]],
        }]);
    }
    return out;
}

class BroadcastAPI {
    constructor(proxy) {
        this.proxy = proxy;
        /** @private Dedup guard — if a vote dialog is already open, subsequent calls return the same promise */
        this._pendingVotePromise = null;
    }

    /**
     * Central broadcast dispatcher — routes through BroadcastQueue when available.
     *
     * When the queue is initialized:
     *   - Online: broadcasts immediately (queue handles the send)
     *   - Offline + queueable op: persists to queue for later drain
     *   - Offline + financial op: throws OfflineNotQueueableError
     *
     * When the queue is NOT initialized: falls back to direct sendOperations.
     *
     * v4.5.0: online broadcasts resolve only once the tx is in a block
     * (see _installSynchronousSend). A successful result is
     * { id, block_num, trx_num, rc_cost } — `block_num` is the block that
     * contains the tx. A tx that no block included before its expiration
     * throws PixaAPIError('TX_EXPIRED'); the catch below correctly treats
     * that as a chain error (re-checks connectivity, then propagates) rather
     * than as "offline". Expect the await to take 1.5–4 s.
     *
     * v6.3: `key` is normally a YOLOBuffer from keyManager.requestKeyBuffer()
     * (WIF strings and caller-owned PrivateKey instances still work). The
     * PrivateKey is derived inside PixaProxyAPI#_withPrivateKey and zeroed
     * there; with config.SIGN_THEN_SEND the key never spans the network wait.
     *
     * @param {Array} operations — [[opName, opData], ...] tuples
     * @param {YOLOBuffer|string|PrivateKey} key — signing key
     * @param {object} [meta={}] — Metadata for dedup/display { account, keyType, ... }
     * @returns {Promise<object>} Broadcast result ({ id, block_num, trx_num, rc_cost }) or queue entry
     * @private
     */
    async _send(operations, key, meta = {}, broadcastFn = null) {
        // Resolved once and reused by both queue paths below. Derived from the
        // whole operation array, not just operations[0] — see
        // PixaProxyAPI#_inferKeyTypeForOps.
        const keyType = meta.keyType || this.proxy._inferKeyTypeForOps(operations);

        // ── Offline + queue: defer (queue's broadcastFn re-resolves key at drain time) ──
        // SECURITY: checked *before* deriving the PrivateKey. The queue resolves
        // its own key when it drains, so deriving one here would leave a live
        // 32-byte secret on the heap for a value that is never used.
        // v4.8: the queued entry names its signer — the active account when
        // the caller named none — so it is only ever drained by that account.
        const queueMeta = () => ({
            ...meta, keyType,
            account: meta.account || this.proxy.sessionManager?.currentAccount || undefined,
        });
        if (this.proxy.broadcastQueue && this.proxy.connectivity && !this.proxy.connectivity.isOnline) {
            // The queue re-resolves the key at drain time; release ours now.
            if (key instanceof YOLOBuffer) key.destroy();
            const opType = operations[0]?.[0] || 'unknown';
            return this.proxy.broadcastQueue.enqueue(opType, operations, queueMeta());
        }

        // ── Online: sign + broadcast. Key handling lives in
        // PixaProxyAPI#_withPrivateKey (derive, zero what we derived; a
        // caller-owned PrivateKey is left alone — they may reuse it).
        // Single ops go through dpixa's convenience methods (broadcast.vote,
        // broadcast.transfer, …); note that in dpixa those are thin wrappers
        // over sendOperations() (see _installSynchronousSend), so an older
        // comment here blaming sendOperations() alone for "Missing Authority"
        // signature mismatches described a difference in how the op was
        // BUILT, not in signing — the auto-routing is kept for that reason.
        try {
            return await this.proxy._broadcastOperations(operations, key, { broadcastFn });
        } catch (e) {
            // Network failure mid-broadcast — if queue exists, re-check connectivity
            if (this.proxy.broadcastQueue && this.proxy.connectivity) {
                const stillOnline = await this.proxy.connectivity.checkNow();
                if (!stillOnline) {
                    // Actually went offline — try to queue for later
                    const opType = operations[0]?.[0] || 'unknown';
                    return this.proxy.broadcastQueue.enqueue(opType, operations, queueMeta());
                }
            }
            throw e; // Genuine chain/validation error — propagate
        }
    }

    /**
     * Hook for post-broadcast cleanup.
     *
     * v4.4: No persistence layer remains, so there is nothing to invalidate.
     * The method is kept as a no-op to preserve the call sites in `_send()`
     * and the offline broadcast-queue drain path; if a persistence layer is
     * ever reintroduced, this is where invalidation belongs.
     *
     * @private
     */
    async _invalidateAfterBroadcast(_operations, _meta) {
        // Intentionally empty.
    }

    async updateAccount2(paramsOrAccount, jsonMetadata, postingJsonMetadata, extensions = []) {
        let params;
        if (typeof paramsOrAccount === 'object' && paramsOrAccount !== null && paramsOrAccount.account) {
            params = paramsOrAccount;
        } else {
            params = { account: paramsOrAccount, jsonMetadata, postingJsonMetadata, extensions };
        }

        const { account, auth = {}, externalKey } = params;
        const normalizedAccount = normalizeAccount(account);

        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        }

        const requiresActive = auth.owner || auth.active || auth.posting || auth.memo_key ||
            (params.jsonMetadata !== undefined && params.jsonMetadata !== null);

        // Changing the owner authority requires the owner key for signing;
        // all other authority changes require the active key.
        const requiresOwner = !!auth.owner;
        const keyType = requiresOwner ? 'owner' : requiresActive ? 'active' : 'posting';

        // When externalKey is provided, bypass keyManager entirely (used for
        // operations on accounts the logged-in user doesn't own, e.g. portal accounts).
        let key;
        if (externalKey) {
            key = externalKey;
        } else {
            key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, keyType);
        }

        const ensureString = (val) => {
            if (val === null || val === undefined) return "";
            if (typeof val === 'string') return val;
            try { return JSON.stringify(val); } catch (e) { return ""; }
        };

        const op = {
            account: normalizedAccount,
            json_metadata: ensureString(params.jsonMetadata),
            posting_json_metadata: ensureString(params.postingJsonMetadata),
            extensions: params.extensions || []
        };

        if (auth.owner) op.owner = auth.owner;
        if (auth.active) op.active = auth.active;
        if (auth.posting) op.posting = auth.posting;
        if (auth.memo_key) op.memo_key = auth.memo_key;

        return this._send(
            [['account_update2', op]], key,
            { account: normalizedAccount, keyType });
    }

    async updateProfile(account, profileObject, externalKey) {
        const normalizedAccount = normalizeAccount(account);

        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        }

        const [accountData] = await this.proxy.client.database.getAccounts([normalizedAccount]);
        if (!accountData) throw new PixaAPIError('Account not found', 'ACCOUNT_NOT_FOUND');

        let currentPostingMeta = {};
        try {
            if (accountData.posting_json_metadata) {
                currentPostingMeta = JSON.parse(accountData.posting_json_metadata);
            }
        } catch (e) {}

        const currentProfile = (currentPostingMeta.profile && typeof currentPostingMeta.profile === 'object' && !Array.isArray(currentPostingMeta.profile))
            ? currentPostingMeta.profile : {};
        const newPostingMeta = {
            ...currentPostingMeta,
            profile: { ...currentProfile, ...profileObject }
        };

        const result = await this.updateAccount2({
            account: normalizedAccount,
            jsonMetadata: accountData.json_metadata,
            postingJsonMetadata: newPostingMeta,
            externalKey: externalKey || undefined,
        });

        // v4.4: No persistence layer, so no stale cache to invalidate —
        // the next getAccounts() call will already hit the chain.

        if (this.proxy.eventEmitter) {
            this.proxy.eventEmitter.emit('profile_updated', { account: normalizedAccount, profile: newPostingMeta.profile });
        }

        return result;
    }

    /**
     * Vote on a post or comment.
     *
     * When {@link PixaProxyAPI#askVote} is `true`, the method emits a
     * `vote_weight_required` event instead of broadcasting immediately,
     * giving the UI a chance to display a weight-adjustment dialog.
     * The event payload includes `broadcast(finalWeight)` and `cancel()`
     * callbacks so the dialog can finalise or abort the vote.
     *
     * A vote sent without that dialog and refused (by the chain, or for want
     * of a key) emits `vote_failed` { voter, author, permlink, weight, error }
     * before the promise rejects.
     *
     * Resolves to a *vote outcome* describing what actually happened, so callers
     * can drive optimistic UI from the real result rather than the weight they
     * passed in (the dialog may cancel, flip the sign, or set the weight to 0):
     *
     *   { outcome: 'nothing',    weight: 0,           result: null }   // cancelled
     *   { outcome: 'positive',   weight: <w  > 0>,    result: <tx> }   // upvote
     *   { outcome: 'negative',   weight: <w  < 0>,    result: <tx> }   // downvote
     *   { outcome: 'withdrawal', weight: 0,           result: <tx> }   // vote cleared
     *
     * `outcome` is one of {@link VOTE_OUTCOME}. The previous contract resolved
     * the raw broadcast result (or `null` on cancel); that result is still
     * available under `.result`.
     *
     * @param {string} voter - The voting account
     * @param {string} author - The content author
     * @param {string} permlink - The content permlink
     * @param {number} weight - Vote weight (-10000 to 10000)
     * @returns {Promise<{outcome: string, weight: number, result: (object|null)}>}
     */
    async vote(voter, author, permlink, weight) {
        const normalizedVoter = normalizeAccount(voter);
        const normalizedAuthor = normalizeAccount(author);

        if (!normalizedVoter || !normalizedAuthor) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        // ── Broadcast-level dedup: same (voter, author, permlink) in-flight → return existing promise ──
        if (!this._inflightVotes) this._inflightVotes = new Map();
        const voteKey = `${normalizedVoter}/${normalizedAuthor}/${permlink}`;
        if (this._inflightVotes.has(voteKey)) {
            return this._inflightVotes.get(voteKey);
        }

        // ── Internal broadcast helper (shared by direct & deferred paths) ──
        const _broadcastVote = async (finalWeight) => {
            const key = await this.proxy.keyManager.requestKeyBuffer(normalizedVoter, 'posting');

            const op = {
                voter: normalizedVoter,
                author: normalizedAuthor,
                permlink,
                weight: finalWeight,
            };

            // v4.5.0: _send() now resolves on inclusion in a block (1.5–4 s),
            // so tell the UI the vote is on its way before the wait. This is
            // the moment for the optimistic vote; `vote_done` below is the
            // confirmation, and a throw between the two means it was NOT
            // broadcast (queued offline, rejected, or TX_EXPIRED).
            if (this.proxy.eventEmitter) {
                this.proxy.eventEmitter.emit('vote_pending', {
                    voter: normalizedVoter,
                    author: normalizedAuthor,
                    permlink,
                    weight: finalWeight,
                    outcome: classifyVoteOutcome(finalWeight),
                });
            }

            const result = await this._send(
                [['vote', op]], key,
                { account: normalizedVoter, voter: normalizedVoter, author: normalizedAuthor, permlink, keyType: 'posting' }
            );

            // Single success notification for the UI. Emitted here so it fires
            // exactly once for BOTH the weight-dialog path and the direct path,
            // and never on cancel (cancellation never calls _broadcastVote).
            // Listeners (e.g. the snackbar in Index) own the user-facing message,
            // so components no longer emit their own success snackbar — this is
            // what removes the duplicate "voted" toast.
            //
            // v4.5.0: fires after the tx is in a block. `blockNum` is the block
            // that contains it (null when the op was queued offline, in which
            // case `result` is the queue entry). Hivemind indexes that block a
            // second or two later — re-read through votes.awaitVoteVisible() or
            // transaction.awaitHivemindBlock(blockNum), not a single fetch.
            if (this.proxy.eventEmitter) {
                this.proxy.eventEmitter.emit('vote_done', {
                    voter: normalizedVoter,
                    author: normalizedAuthor,
                    permlink,
                    weight: finalWeight,
                    outcome: classifyVoteOutcome(finalWeight),
                    result,
                    blockNum: Number.isInteger(result?.block_num) ? result.block_num : null,
                });
            }

            // v4.3.0: Entity/query invalidation handled centrally by _send()._invalidateAfterBroadcast()
            return result;
        };

        // Wrap the entire vote flow in the dedup guard
        const votePromise = (async () => {
            // ── Deferred path: let the UI adjust weight before broadcasting ──
            // Skip dialog for vote withdrawals (weight 0) — nothing to adjust
            if (weight !== 0 && this.proxy.askVote && this.proxy.eventEmitter) {
                if (this._pendingVotePromise) return this._pendingVotePromise;

                this._pendingVotePromise = new Promise((resolve, reject) => {
                    this.proxy.eventEmitter.emit('vote_weight_required', {
                        voter: normalizedVoter,
                        author: normalizedAuthor,
                        permlink,
                        weight,
                        defaultVotingPower: this.proxy.defaultVotingPower,
                        broadcast: async (finalWeight) => {
                            try {
                                const result = await _broadcastVote(finalWeight);
                                // Resolve with the *actual* outcome (the dialog may have
                                // changed the sign or dragged the weight to 0), so the
                                // optimistic UI reflects what was really broadcast.
                                resolve({
                                    outcome: classifyVoteOutcome(finalWeight),
                                    weight: finalWeight,
                                    result,
                                });
                                // Return the raw tx result — the dialog/Index await this.
                                return result;
                            } catch (e) {
                                reject(e);
                                throw e;
                            }
                        },
                        // Dialog dismissed → nothing was broadcast. Callers must NOT
                        // apply an optimistic vote for this outcome.
                        cancel: () => {
                            resolve({ outcome: VOTE_OUTCOME.NOTHING, weight: 0, result: null });
                        },
                    });
                }).finally(() => {
                    this._pendingVotePromise = null;
                });

                return this._pendingVotePromise;
            }

            // ── Direct path: broadcast immediately ──
            // The weight dialog shows an error itself and stays open; here there
            // is no dialog, so `vote_failed` lets the UI say why the vote did
            // not count (Index shows one snackbar, components show none).
            try {
                const result = await _broadcastVote(weight);
                return { outcome: classifyVoteOutcome(weight), weight, result };
            } catch (e) {
                if (this.proxy.eventEmitter) {
                    this.proxy.eventEmitter.emit('vote_failed', {
                        voter: normalizedVoter,
                        author: normalizedAuthor,
                        permlink,
                        weight,
                        error: e,
                    });
                }
                throw e;
            }
        })();

        // Register in-flight, clear when settled
        this._inflightVotes.set(voteKey, votePromise);
        votePromise.finally(() => { this._inflightVotes.delete(voteKey); }).catch(() => { /* the caller has it */ });

        return votePromise;
    }

    /**
     * Publish a post (parentAuthor '') — blog or artwork — or a comment.
     *
     * v4.9.0: a new one pays the reward beneficiary, @rex at its weight
     * (REWARD_BENEFICIARY): PixaProxyAPI#_broadcastOperations sends a
     * comment_options carrying it in the same transaction. On a permlink that
     * already exists the chain takes this as an edit, which goes out as
     * before (updateComment() is the edit path).
     *
     * @param {object} params — { parentAuthor?, parentPermlink?, author,
     *        permlink, title?, body, jsonMetadata? }
     * @returns {Promise<object>} broadcast result
     */
    async comment(params) {
        const { parentAuthor = "", parentPermlink = "", author, permlink, title = "", body, jsonMetadata = {} } = params;
        const normalizedAuthor = normalizeAccount(author);
        const normalizedParentAuthor = parentAuthor ? normalizeAccount(parentAuthor) : "";

        if (!normalizedAuthor) {
            throw new PixaAPIError('Invalid author parameter', 'INVALID_ACCOUNT');
        }

        const jsonMetadataValue = typeof jsonMetadata === 'string'
            ? jsonMetadata+""
            : JSON.stringify(jsonMetadata)+"";

        const op = {
            author: ""+normalizedAuthor,
            body: ""+body,
            json_metadata: ""+jsonMetadataValue,
            parent_author: ""+normalizedParentAuthor,
            parent_permlink: ""+parentPermlink,
            permlink: ""+permlink,
            title: ""+title
        };


        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAuthor, 'posting');
        const result = await this.proxy._broadcastOperations([['comment', op]], key);

        // ── Post-broadcast: invalidate caches and notify listeners ─────────
        // Top-level posts (parent_author === '') and replies are distinguished
        // by separate events so page-level listeners can react narrowly
        // (e.g. Feed only cares about new posts; Profile's "comments" tab only
        // cares about replies). Invalidation is fire-and-forget — it matches
        // the contract of _invalidateAfterBroadcast and must never block the
        // caller's success path.
        try {
            await this._invalidateAfterBroadcast(
                [['comment', { ...op }]],
                { account: normalizedAuthor, keyType: 'posting' }
            );
        } catch (_) { /* opportunistic cache hygiene */ }

        if (this.proxy.eventEmitter) {
            // Parse json_metadata once so listeners don't each redo the work.
            // Legacy/buggy posts ship invalid JSON; treat that as "no metadata"
            // rather than failing the emit.
            let parsedMeta = null;
            try { parsedMeta = JSON.parse(jsonMetadataValue); } catch (_) { parsedMeta = null; }

            const isReply = normalizedParentAuthor !== '';
            const eventName = isReply ? 'comment_published' : 'post_published';
            const payload = {
                author: normalizedAuthor,
                permlink,
                parentAuthor: normalizedParentAuthor,
                parentPermlink,
                title,
                jsonMetadata: parsedMeta,
            };
            try { this.proxy.eventEmitter.emit(eventName, payload); } catch (_) {}
        }

        return result;
    }

    /**
     * Set comment options (beneficiaries, payout settings, etc.)
     *
     * v4.9.0: beneficiaries set here include @rex's share
     * (REWARD_BENEFICIARY, merged in by PixaProxyAPI#_broadcastOperations).
     * The chain takes beneficiaries once, before the first vote — a post or
     * comment published through comment() has them already — so this is for
     * the payout settings, which can only be lowered (payout ceiling, PXS
     * percent) or switched off (votes, curation).
     * @param {object} params
     */
    async commentOptions(params) {
        const { author, permlink, maxAcceptedPayout, percentPxs, allowVotes, allowCurationRewards, extensions } = params;
        const normalizedAuthor = normalizeAccount(author);

        if (!normalizedAuthor) {
            throw new PixaAPIError('Invalid author parameter', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAuthor, 'posting');

        const op = {
            author: normalizedAuthor,
            permlink,
            max_accepted_payout: translateAssetToChain(maxAcceptedPayout || '1000000.000 PXS'),
            // v4.9.0: `percent_pxs`, the name dpixa serializes and the node
            // reads. It was `percent_hbd`: dpixa signed 0 for the missing
            // field, the node read its default 10000, no signature matched.
            percent_pxs: percentPxs !== undefined ? percentPxs : 10000,
            allow_votes: allowVotes !== undefined ? allowVotes : true,
            allow_curation_rewards: allowCurationRewards !== undefined ? allowCurationRewards : true,
            extensions: extensions || []
        };

        return this._send(
            [['comment_options', op]], key,
            { account: normalizedAuthor, keyType: 'posting' });
    }

    async transfer(from, to, amount, memo = '') {
        const normalizedFrom = normalizeAccount(from);
        const normalizedTo = normalizeAccount(to);

        if (!normalizedFrom || !normalizedTo) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        // SECURITY FIX (v3.5.2): Validate amount format before broadcasting
        if (!VALIDATORS.safe_asset(amount)) {
            throw new PixaAPIError('Invalid amount format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        const op = {
            from: normalizedFrom,
            to: normalizedTo,
            amount: translateAssetToChain(amount),
            memo
        };
        return this._send(
            [['transfer', op]],
            key,
            { account: normalizedFrom, keyType: 'active' },
            (privateKey) => this.proxy.client.broadcast.transfer(op, privateKey)
        );
    }

    /**
     * Promote a post: burn PXS for it.
     *
     * A transfer of PXS to `null` whose memo is the post's address,
     * "/category/@author/permlink": the `url` the node prints for the post,
     * with the category it was posted in ("/pixelart/@alice/cat"). The chain
     * burns whatever `null` receives; the indexer (Pixamind) adds the amount
     * to the post's `promoted` total, which ranks the promoted feed
     * (communities.getRankedPosts({ sort: 'promoted' })) while the post
     * awaits its payout. Burns from any account add up.
     *
     * Checked here, because a burn that names no post is still a burn —
     * nothing is refunded:
     *   - PXS only, from 0.001 (PIXA sent to `null` burns without promoting);
     *   - the memo is built here (promotionMemo), in a form the node's
     *     indexer counts: the address, or "@author/permlink" where the node
     *     counts only that one or the category is not known.
     * NOT checked here: that the post exists, is a root post and still
     * awaits its payout. A reply, or a post past its payout, takes the burn
     * and is listed nowhere — the caller knows the post (PromotePostDialog
     * reads it back before it offers the action).
     *
     * Emits `post_promoted` { from, author, permlink, amount, memo, result,
     * blockNum } once the tx is in a block. A transfer is never queued
     * offline: this throws OfflineNotQueueableError instead.
     *
     * @param {string} from     - The paying account (signs with its active key)
     * @param {string} author   - The post's author
     * @param {string} permlink - The post's permlink
     * @param {string} amount   - e.g. "1.500 PXS"
     * @param {object} [options]
     * @param {string} [options.category] - The category the post was posted
     *        in, as the chain has it ("pixelart", "portal-169096"): what the
     *        post's `category` says, never a tag or a default in its place.
     */
    async promote(from, author, permlink, amount, options = {}) {
        const normalizedFrom = normalizeAccount(from);
        const normalizedAuthor = normalizeAccount(author);

        if (!normalizedFrom || !normalizedAuthor) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }
        // To the letter, as on chain: the memo has to name the post exactly.
        if (typeof permlink !== 'string' || VALIDATORS.safe_permlink(permlink) !== permlink) {
            throw new PixaAPIError('Invalid permlink', 'INVALID_PARAMS', { permlink });
        }

        const SUPRA = CONFIG.ASSET_SUPRA;   // [on-chain symbol, display symbol]
        const parsed = typeof amount === 'string' ? /^(\d{1,12})\.(\d{3}) ([A-Z]{3,6})$/.exec(amount) : null;
        if (!parsed || (parsed[3] !== SUPRA[0] && parsed[3] !== SUPRA[1])) {
            throw new PixaAPIError(
                `A promotion is paid in ${SUPRA[1]}, written like "1.500 ${SUPRA[1]}"`, 'INVALID_AMOUNT', { amount });
        }
        if (Number(parsed[1]) === 0 && Number(parsed[2]) === 0) {
            throw new PixaAPIError(`A promotion starts at 0.001 ${SUPRA[1]}`, 'INVALID_AMOUNT', { amount });
        }

        const memo = await this.promotionMemo(normalizedAuthor, permlink, options);
        const result = await this.transfer(normalizedFrom, 'null', amount, memo);

        if (this.proxy.eventEmitter) {
            try {
                this.proxy.eventEmitter.emit('post_promoted', {
                    from: normalizedFrom,
                    author: normalizedAuthor,
                    permlink,
                    amount,
                    memo,
                    result,
                    blockNum: Number.isInteger(result?.block_num) ? result.block_num : null,
                });
            } catch (_) {}
        }

        return result;
    }

    /**
     * The memo promote() writes for a post, as things stand now.
     *
     *   "/pixelart/@alice/cat"   the post's address, when its category is
     *                            given and the node's indexer counts this
     *                            memo (communities.getPromotionMemos)
     *   "@alice/cat"             otherwise: the memo every Pixamind counts
     *
     * The short memo is never a failure: it promotes the same post. It is
     * what a node on Pixamind 1.0.0 or earlier needs — there the address is
     * not read and its PXS would burn for nothing — and what is written when
     * the category is missing or is not a plain slug (a tag in its place
     * would make the address of another post).
     *
     * Asks the node, at most once a minute and for PROMOTION_MEMOS_WAIT_MS at
     * most: no answer in time is no address. For the dialog, which shows the
     * memo before the button is pressed; promote() asks again when it sends.
     *
     * @param {string} author
     * @param {string} permlink
     * @param {object} [options]
     * @param {string} [options.category] - See promote().
     * @returns {Promise<string>}
     */
    async promotionMemo(author, permlink, options = {}) {
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }
        if (typeof permlink !== 'string' || VALIDATORS.safe_permlink(permlink) !== permlink) {
            throw new PixaAPIError('Invalid permlink', 'INVALID_PARAMS', { permlink });
        }

        const short = `@${normalizedAuthor}/${permlink}`;
        const category = VALIDATORS.safe_category_segment(options ? options.category : null);
        const reader = this.proxy.communities;
        if (!category || !reader || typeof reader.getPromotionMemos !== 'function') return short;

        let counted = [];
        try {
            counted = await new Promise((resolve) => {
                const timer = setTimeout(() => resolve([]), PROMOTION_MEMOS_WAIT_MS);
                Promise.resolve()
                    .then(() => reader.getPromotionMemos())
                    .then((forms) => { clearTimeout(timer); resolve(Array.isArray(forms) ? forms : []); },
                          () => { clearTimeout(timer); resolve([]); });
            });
        } catch (_) { counted = []; }

        return counted.includes(PROMOTION_MEMO_ADDRESS) ? `/${category}/${short}` : short;
    }

    /**
     * Power up (transfer to vesting)
     * @param {string} from - Source account
     * @param {string} to - Destination account (can be same or different)
     * @param {string} amount - Amount in PXA (e.g., "100.000 PXA")
     */
    async transferToVesting(from, to, amount) {
        const normalizedFrom = normalizeAccount(from);
        const normalizedTo = normalizeAccount(to) || normalizedFrom;

        if (!normalizedFrom) {
            throw new PixaAPIError('Invalid from account', 'INVALID_ACCOUNT');
        }

        // SECURITY FIX (v3.5.2): Validate amount format before broadcasting
        if (!VALIDATORS.safe_asset(amount)) {
            throw new PixaAPIError('Invalid amount format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['transfer_to_vesting', {
                from: normalizedFrom,
                to: normalizedTo,
                amount: translateAssetToChain(amount)
            }]],
            key,
            { account: normalizedFrom, keyType: 'active' }
        );
    }

    /**
     * Power down (withdraw vesting)
     * @param {string} account - Account to power down
     * @param {string} vestingShares - Amount in PXP (e.g., "1000000.000000 PXP"), use "0.000000 PXP" to cancel
     */
    async withdrawVesting(account, vestingShares) {
        const normalizedAccount = normalizeAccount(account);

        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');
        }

        // SECURITY FIX (v3.5.2): Validate amount format before broadcasting
        if (!VALIDATORS.safe_asset(vestingShares)) {
            throw new PixaAPIError('Invalid vesting shares format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, 'active');
        return this._send(
            [['withdraw_vesting', {
                account: normalizedAccount,
                vesting_shares: translateAssetToChain(vestingShares)
            }]],
            key,
            { account: normalizedAccount, keyType: 'active' }
        );
    }

    /**
     * Delegate vesting shares
     * @param {string} delegator - Account delegating
     * @param {string} delegatee - Account receiving delegation
     * @param {string} vestingShares - Amount in PXP (use "0.000000 PXP" to undelegate)
     */
    async delegateVestingShares(delegator, delegatee, vestingShares) {
        const normalizedDelegator = normalizeAccount(delegator);
        const normalizedDelegatee = normalizeAccount(delegatee);

        if (!normalizedDelegator || !normalizedDelegatee) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        // SECURITY FIX (v3.5.2): Validate amount format before broadcasting
        if (!VALIDATORS.safe_asset(vestingShares)) {
            throw new PixaAPIError('Invalid vesting shares format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedDelegator, 'active');
        return this._send(
            [['delegate_vesting_shares', {
                delegator: normalizedDelegator,
                delegatee: normalizedDelegatee,
                vesting_shares: translateAssetToChain(vestingShares)
            }]],
            key,
            { account: normalizedDelegator, keyType: 'active' }
        );
    }

    /**
     * Transfer to savings
     */
    async transferToSavings(from, to, amount, memo = '') {
        const normalizedFrom = normalizeAccount(from);
        const normalizedTo = normalizeAccount(to);

        if (!normalizedFrom || !normalizedTo) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        // SECURITY FIX (v3.5.2): Validate amount format before broadcasting
        if (!VALIDATORS.safe_asset(amount)) {
            throw new PixaAPIError('Invalid amount format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['transfer_to_savings', {
                from: normalizedFrom,
                to: normalizedTo,
                amount: translateAssetToChain(amount),
                memo
            }]],
            key,
            { account: normalizedFrom, keyType: 'active' }
        );
    }

    /**
     * Transfer from savings (initiates 3-day withdrawal)
     */
    async transferFromSavings(from, requestId, to, amount, memo = '') {
        const normalizedFrom = normalizeAccount(from);
        const normalizedTo = normalizeAccount(to);

        if (!normalizedFrom || !normalizedTo) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        // SECURITY FIX (v3.5.2): Validate amount format before broadcasting
        if (!VALIDATORS.safe_asset(amount)) {
            throw new PixaAPIError('Invalid amount format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['transfer_from_savings', {
                from: normalizedFrom,
                request_id: requestId,
                to: normalizedTo,
                amount: translateAssetToChain(amount),
                memo
            }]],
            key,
            { account: normalizedFrom, keyType: 'active' }
        );
    }

    /**
     * Cancel pending savings withdrawal
     */
    async cancelTransferFromSavings(from, requestId) {
        const normalizedFrom = normalizeAccount(from);

        if (!normalizedFrom) {
            throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['cancel_transfer_from_savings', {
                from: normalizedFrom,
                request_id: requestId
            }]], key,
            { account: normalizedFrom, keyType: 'active' });
    }

    /**
     * Claim pending rewards
     * @param {string} account - Account claiming rewards
     * @param {string} rewardPixa - PXA reward to claim (e.g., "1.000 PXA")
     * @param {string} rewardPxs - PXS reward to claim (e.g., "0.500 PXS")
     * @param {string} rewardVests - PXP reward to claim (e.g., "100.000000 PXP")
     */
    async claimRewardBalance(account) {
        const normalizedAccount = normalizeAccount(account);

        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');
        }

        // Fetch the raw (unsanitized) account to get reward balances in chain symbols
        const [rawAccount] = await this.proxy.client.database.getAccounts([normalizedAccount]);
        if (!rawAccount) {
            throw new PixaAPIError('Account not found', 'ACCOUNT_NOT_FOUND');
        }

        // Chain returns PIXA / PXS / VESTS but signing requires TESTS / TBD / VESTS
        const rewardPixa  = rawAccount.reward_pixa_balance    || '0.000 PIXA';
        const rewardPxs   = rawAccount.reward_pxs_balance     || '0.000 PXS';
        const rewardVests = rawAccount.reward_vesting_balance  || '0.000000 VESTS';

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, 'posting');
        const op = {
            account: normalizedAccount,
            reward_pixa: translateAssetToChain(rewardPixa),
            reward_pxs:  translateAssetToChain(rewardPxs),
            reward_vests: rewardVests,
        };
        return this._send(
            [['claim_reward_balance', op]], key,
            { account: normalizedAccount, keyType: 'posting' }
        );
    }

    /**
     * Create or update a recurring transfer: `amount` every `recurrence`
     * hours, `executions` times. The chain keeps one schedule per
     * (from, to): sending again to the same recipient updates it.
     *
     * To STOP a schedule use cancelRecurrentTransfer(). A call that asks for a
     * cancel the old way — executions 0, as this method used to document, or
     * a zero amount — is routed there, because the chain rejects executions 0
     * outright ("Executions must be at least 1").
     *
     * @param {object} params
     * @param {string} params.from
     * @param {string} params.to
     * @param {string} params.amount - e.g. "209.000 PIXA"
     * @param {string} [params.memo='']
     * @param {number} params.recurrence - hours between transfers (chain minimum 24)
     * @param {number} params.executions - number of transfers, at least 1
     */
    async recurrentTransfer(params) {
        const { from, to, amount, memo = '', recurrence, executions } = params;
        const normalizedFrom = normalizeAccount(from);
        const normalizedTo = normalizeAccount(to);

        if (!normalizedFrom || !normalizedTo) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const chainAmount = translateAssetToChain(amount);
        const parsed = parseAsset(chainAmount);
        const runs = Number(executions);

        if (runs === 0 || (parsed && parsed.amount === 0)) {
            return this.cancelRecurrentTransfer(normalizedFrom, normalizedTo, parsed ? parsed.symbol : undefined);
        }
        if (!Number.isInteger(runs) || runs < 1 || runs > 65535) {
            throw new PixaAPIError(
                'executions must be a whole number from 1 to 65535 (to stop a schedule, use cancelRecurrentTransfer)',
                'INVALID_PARAMS',
                { executions }
            );
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['recurrent_transfer', {
                from: normalizedFrom,
                to: normalizedTo,
                amount: chainAmount,
                memo,
                recurrence, // Hours between transfers
                executions: runs, // Number of transfers, ≥ 1
                extensions: []
            }]],
            key,
            { account: normalizedFrom, keyType: 'active' }
        );
    }

    /**
     * Cancel a recurring transfer.
     *
     * There is no dedicated cancel operation: a recurrent_transfer for the same
     * (from, to) with amount 0 deletes the schedule. Only the sender can do it
     * (active authority of `from`); the recipient has no hold on the schedule.
     * Recurrence and executions are ignored by the deletion but must pass
     * validation — see RECURRENT_TRANSFER_CANCEL.
     *
     * The sender's live schedules are read first, so that:
     *   - a schedule that is already gone (cancelled, or its last execution
     *     ran) resolves `{ notFound: true }` instead of the chain's misleading
     *     "Cannot create a recurrent transfer with 0 amount";
     *   - a schedule created with a non-zero pair_id (by another client) fails
     *     with PAIR_ID_UNSUPPORTED: dpixa serializes this operation's
     *     extensions as void, so it can only address pair_id 0;
     *   - the zero amount carries the schedule's own symbol.
     * The read goes to the node directly rather than through
     * AccountsAPI#findRecurrentTransfers, which answers [] on failure and would
     * turn a network error into a false "not found". When the read fails the
     * cancel is broadcast anyway and the chain decides.
     *
     * @param {string} from - Sender of the schedule (signs with active)
     * @param {string} to - Recipient of the schedule
     * @param {string} [symbol] - Chain symbol ('PIXA' | 'PXS'), used only when
     *        the live schedule could not be read. The wallet's 'PXA' label is
     *        accepted for PIXA.
     * @returns {Promise<object>} broadcast result, or `{ notFound: true }`
     */
    async cancelRecurrentTransfer(from, to, symbol) {
        const normalizedFrom = normalizeAccount(from);
        const normalizedTo = normalizeAccount(to);

        if (!normalizedFrom || !normalizedTo) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        // null = could not read (broadcast anyway); [] = read, nothing to cancel.
        let schedules = null;
        try {
            const rows = await this.proxy.client.call('condenser_api', 'find_recurrent_transfers', [normalizedFrom]);
            if (Array.isArray(rows)) schedules = rows.filter(r => r && r.to === normalizedTo);
        } catch (e) {
            console.warn('[BroadcastAPI] cancelRecurrentTransfer: could not read the schedule, broadcasting anyway:', e.message);
        }

        const LIQUID = CONFIG.ASSET_LIQUID[0];
        const SUPRA = CONFIG.ASSET_SUPRA[0];
        let chainSymbol = null;

        if (schedules) {
            if (schedules.length === 0) return { notFound: true };
            // pair_id is absent on nodes older than HF28: that is pair 0.
            const target = schedules.find(r => !Number(r.pair_id));
            if (!target) {
                throw new PixaAPIError(
                    `The recurring transfer to @${normalizedTo} uses pair_id ${schedules[0].pair_id}, which this app cannot cancel`,
                    'PAIR_ID_UNSUPPORTED',
                    { from: normalizedFrom, to: normalizedTo, pairIds: schedules.map(r => r.pair_id) }
                );
            }
            const live = parseAsset(typeof target.amount === 'string' ? target.amount : '');
            if (live && (live.symbol === LIQUID || live.symbol === SUPRA)) chainSymbol = live.symbol;
        }

        if (!chainSymbol) {
            const s = String(symbol || '').trim().toUpperCase();
            const mapped = s === 'PXA' ? LIQUID : (ASSET_MAP_TO_CHAIN[s] || s || LIQUID);
            if (mapped !== LIQUID && mapped !== SUPRA) {
                throw new PixaAPIError(`Recurring transfers are in ${LIQUID} or ${SUPRA}, not ${s}`, 'INVALID_AMOUNT', { symbol });
            }
            chainSymbol = mapped;
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['recurrent_transfer', {
                from: normalizedFrom,
                to: normalizedTo,
                amount: formatAssetString(0, chainSymbol),   // amount 0 = delete
                memo: '',
                recurrence: RECURRENT_TRANSFER_CANCEL.recurrence,
                executions: RECURRENT_TRANSFER_CANCEL.executions,
                extensions: []                                // pair_id 0
            }]],
            key,
            { account: normalizedFrom, keyType: 'active' }
        );
    }

    async follow(follower, following) {
        const normalizedFollower = normalizeAccount(follower);
        const normalizedFollowing = normalizeAccount(following);

        if (!normalizedFollower || !normalizedFollowing) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFollower, 'posting');
        return this._send(
            [['custom_json', {
                required_auths: [],
                required_posting_auths: [normalizedFollower],
                id: 'follow',
                json: JSON.stringify(['follow', { follower: normalizedFollower, following: normalizedFollowing, what: ['blog'] }])
            }]],
            key,
            { account: normalizedFollower, keyType: 'posting' }
        );
    }

    async unfollow(follower, following) {
        const normalizedFollower = normalizeAccount(follower);
        const normalizedFollowing = normalizeAccount(following);

        if (!normalizedFollower || !normalizedFollowing) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFollower, 'posting');
        return this._send(
            [['custom_json', {
                required_auths: [],
                required_posting_auths: [normalizedFollower],
                id: 'follow',
                json: JSON.stringify(['follow', { follower: normalizedFollower, following: normalizedFollowing, what: [] }])
            }]],
            key,
            { account: normalizedFollower, keyType: 'posting' }
        );
    }

    /**
     * Mute a user
     */
    async mute(follower, following) {
        const normalizedFollower = normalizeAccount(follower);
        const normalizedFollowing = normalizeAccount(following);

        if (!normalizedFollower || !normalizedFollowing) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFollower, 'posting');
        return this._send(
            [['custom_json', {
                required_auths: [],
                required_posting_auths: [normalizedFollower],
                id: 'follow',
                json: JSON.stringify(['follow', { follower: normalizedFollower, following: normalizedFollowing, what: ['ignore'] }])
            }]],
            key,
            { account: normalizedFollower, keyType: 'posting' }
        );
    }

    /**
     * Reblog a post onto `account`'s blog, or take that reblog back.
     *
     * A `follow` custom_json — ["reblog", { account, author, permlink }] —
     * that only the indexer reads (Pixamind, as Hivemind before it): the post
     * joins the account's blog, i.e. its profile's posts and its followers'
     * feeds, dated at the reblog. The same operation with `delete: "delete"`
     * removes it again: `options.undo`, or unreblog().
     *
     * Refused on the account's OWN post. A reblog of it adds nothing, and
     * undoing one would take the post itself off the account's blog: the
     * indexer keeps a single blog entry per account and post, and the undo
     * deletes it whoever wrote the post.
     *
     * v4.10.0: `options.undo`; the signer in the queue meta, as follow() and
     * mute() pass it; and `reblog_done` { account, author, permlink, undo,
     * result, blockNum } once the tx is in a block — `blockNum` is null when
     * the operation was queued offline, as for `vote_done`. The indexer shows
     * the change a block or two later, so follow.getRebloggedBy() right
     * after this can still answer with the previous state.
     *
     * @param {string} account  - The account reblogging (signs with its posting key)
     * @param {string} author   - The post's author
     * @param {string} permlink - The post's permlink
     * @param {{ undo?: boolean }} [options]
     */
    async reblog(account, author, permlink, options = {}) {
        const normalizedAccount = normalizeAccount(account);
        const normalizedAuthor = normalizeAccount(author);

        if (!normalizedAccount || !normalizedAuthor) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }
        if (typeof permlink !== 'string' || !permlink) {
            throw new PixaAPIError('Invalid permlink', 'INVALID_PARAMS', { permlink });
        }
        if (normalizedAccount === normalizedAuthor) {
            throw new PixaAPIError('An account cannot reblog its own post', 'INVALID_PARAMS',
                { account: normalizedAccount, author: normalizedAuthor, permlink });
        }

        const undo = !!(options && options.undo);
        const payload = { account: normalizedAccount, author: normalizedAuthor, permlink };
        if (undo) payload.delete = 'delete';

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, 'posting');
        const result = await this._send(
            [['custom_json', {
                required_auths: [],
                required_posting_auths: [normalizedAccount],
                id: 'follow',
                json: JSON.stringify(['reblog', payload])
            }]],
            key,
            { account: normalizedAccount, keyType: 'posting' }
        );

        if (this.proxy.eventEmitter) {
            try {
                this.proxy.eventEmitter.emit('reblog_done', {
                    account: normalizedAccount,
                    author: normalizedAuthor,
                    permlink,
                    undo,
                    result,
                    blockNum: Number.isInteger(result?.block_num) ? result.block_num : null,
                });
            } catch (_) {}
        }

        return result;
    }

    /** Take a reblog back — reblog(account, author, permlink, { undo: true }). */
    async unreblog(account, author, permlink) {
        return this.reblog(account, author, permlink, { undo: true });
    }

    /**
     * Broadcast nft operations (hardfork 31): one or more actions of ONE
     * account, in one transaction, signed with its active key.
     *
     * The funnel under NftAPI (`api.nft`), which builds each action and
     * checks it first — call that. An action is `[tag, payload]` or
     * `[name, payload]` (nft_mint 0, nft_list 1, nft_unlist 2, nft_buy 3,
     * nft_transfer 4); each goes out as its own `nft` operation, written the
     * way condenser_api reads it and dpixa signs it: `[tag, payload]`, with
     * `extensions: []` on the action and on the operation. Several actions
     * are all in the block or none is (a mint and the offer of its editions).
     *
     * Never queued offline (`nft` is not in the queue's policy: it pays or
     * moves value): offline, this throws OfflineNotQueueableError.
     *
     * @param {string} account — the actor of every action
     * @param {Array} actions  — one action, or an array of actions
     * @returns {Promise<object>} { id, block_num, trx_num } once in a block
     */
    async nft(account, actions) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        }
        if (typeof this.proxy.client?.broadcast?.nft !== 'function') {
            // dpixa < 1.7.0 serializes operation 37 as reset_account.
            throw new PixaAPIError('NFT operations need @pixagram/dpixa 1.7.0 or later', 'NOT_SUPPORTED');
        }

        const list = Array.isArray(actions) && Array.isArray(actions[0]) ? actions : [actions];
        if (list.length === 0 || list.length > 8) {
            throw new PixaAPIError('Give one to eight NFT actions', 'INVALID_PARAMS');
        }
        const operations = list.map((action) => {
            const [kind, payload] = Array.isArray(action) ? action : [];
            const tag = typeof kind === 'number' ? kind : NFT_ACTION_TAG[kind];
            if (!Number.isInteger(tag) || tag < 0 || tag > 4 || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
                throw new PixaAPIError('An NFT action is [tag, payload] or [name, payload]', 'INVALID_PARAMS');
            }
            return ['nft', {
                account: normalizedAccount,
                action: [tag, { ...payload, extensions: [] }],
                extensions: [],
            }];
        });

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, 'active');
        return this._send(operations, key, { account: normalizedAccount, keyType: 'active' });
    }

    /**
     * Broadcast a custom_json operation
     * @param {object} params - { requiredAuths, requiredPostingAuths, id, json }
     * @param {object} [auths] - Optional override keys. When provided, bypasses
     *   keyManager and uses the supplied WIF directly.
     *   Shape: { active: '<wif>', posting: '<wif>' }
     *
     * v4.5.1: when `id` is 'community' and the json is the hivemind
     * `[action, payload]` shape, emits `community_updated` once the tx is in
     * a block (or queued offline — `blockNum` is then null, mirroring
     * `vote_done`). The payload is the caller's OWN outgoing op echoed back
     * for optimistic UI; it has not been through the sanitizer, so listeners
     * must render it with the same guards as any other user-supplied text.
     * Hivemind indexes the block a second or two later — read the community
     * back through communities.awaitPropsVisible(), not a single fetch.
     */
    async customJson(params, auths) {
        const { requiredAuths = [], requiredPostingAuths = [], id, json } = params;
        const signingAccount = requiredAuths[0] || requiredPostingAuths[0];
        const keyType = requiredAuths.length > 0 ? 'active' : 'posting';

        let key;
        if (auths && auths[keyType]) {
            key = auths[keyType];
        } else {
            key = await this.proxy.keyManager.requestKeyBuffer(normalizeAccount(signingAccount), keyType);
        }

        const jsonString = typeof json === 'string' ? json : JSON.stringify(json);

        const result = await this._send(
            [['custom_json', {
                required_auths: requiredAuths.map(a => normalizeAccount(a)),
                required_posting_auths: requiredPostingAuths.map(a => normalizeAccount(a)),
                id,
                json: jsonString
            }]],
            key,
            { account: normalizeAccount(signingAccount), keyType }
        );

        if (id === 'community' && this.proxy.eventEmitter) {
            try {
                const parsed = JSON.parse(jsonString);
                if (Array.isArray(parsed) && typeof parsed[0] === 'string'
                    && parsed[1] && typeof parsed[1] === 'object' && !Array.isArray(parsed[1])) {
                    const payload = parsed[1];
                    this.proxy.eventEmitter.emit('community_updated', {
                        community: typeof payload.community === 'string' ? payload.community : null,
                        action: parsed[0],
                        payload,                 // outgoing op, NOT sanitized
                        signer: normalizeAccount(signingAccount),
                        result,
                        blockNum: Number.isInteger(result?.block_num) ? result.block_num : null,
                    });
                }
            } catch (_) { /* listener notification is best-effort */ }
        }

        return result;
    }

    async deleteComment(author, permlink) {
        const normalizedAuthor = normalizeAccount(author);

        if (!normalizedAuthor) {
            throw new PixaAPIError('Invalid author', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAuthor, 'posting');
        const result = await this._send(
            [['delete_comment', { author: normalizedAuthor, permlink }]], key,
            { account: normalizedAuthor, keyType: 'posting' });

        // Fire-and-forget cache invalidation + listener notification, paired
        // with the comment()/post_published path so deletions and creations
        // travel through the same notification channel.
        try {
            await this._invalidateAfterBroadcast(
                [['delete_comment', { author: normalizedAuthor, permlink }]],
                { account: normalizedAuthor, keyType: 'posting' }
            );
        } catch (_) {}

        if (this.proxy.eventEmitter) {
            try {
                this.proxy.eventEmitter.emit('content_deleted', {
                    author: normalizedAuthor,
                    permlink,
                });
            } catch (_) {}
        }

        return result;
    }

    /**
     * Edit an existing post or comment in place.
     *
     * HIVE-style edits re-broadcast the `comment` op with the SAME permlink,
     * parent_author and parent_permlink — the chain treats that as an update.
     * The current on-chain version is fetched first (raw, un-sanitized) so:
     *   - omitted fields keep their existing values,
     *   - jsonMetadata can be shallow-merged onto the current metadata,
     *   - the body diff is computed against the exact bytes the chain holds.
     *
     * When the body changed, a diff-match-patch patch is sent instead of the
     * full body whenever it is provably safe AND smaller (see
     * makeContentEditPatch) — the canonical bandwidth optimization from
     * https://developers.hive.io/tutorials-javascript/edit_content_patching.html.
     * In every other case the full new body is sent, which the chain accepts
     * unconditionally.
     *
     * @param {object} params
     * @param {string}        params.author        - Content author (must be the signer).
     * @param {string}        params.permlink      - Content permlink.
     * @param {string}        [params.body]        - New body (markdown / base64 / text).
     *                                               Omit to keep the current body.
     * @param {string}        [params.title]       - New title. Omit to keep current.
     * @param {object|string} [params.jsonMetadata]- Metadata patch or replacement.
     * @param {boolean}       [params.metadataMerge=true] - true: shallow-merge onto
     *                                               current metadata; false: replace it.
     * @param {string[]}      [params.addTags]     - Tags to append to metadata.tags
     *                                               (deduped, applied after the merge).
     * @param {string[]}      [params.removeTags]  - Tags to strip from metadata.tags.
     * @returns {Promise<object>} Broadcast result, or `{ unchanged: true }` when
     *                            nothing differs from the on-chain version.
     */
    async updateComment(params) {
        const { author, permlink, body, title, jsonMetadata, metadataMerge = true, addTags, removeTags } = params || {};
        const normalizedAuthor = normalizeAccount(author);

        if (!normalizedAuthor || !permlink) {
            throw new PixaAPIError('Invalid author/permlink parameters', 'INVALID_ACCOUNT');
        }

        // ── 1. Current on-chain version — raw mode: body and json_metadata
        //       exactly as stored, no sanitization, no annotations. The patch
        //       base MUST be these bytes, not the sanitized HTML the UI shows.
        const current = await this.proxy.content.getContent(normalizedAuthor, permlink, { raw: true });
        if (!current || !current.author) {
            throw new PixaAPIError('Content not found — cannot edit', 'CONTENT_NOT_FOUND');
        }

        const currentBody = String(current.body || '');
        let currentMeta = {};
        try {
            const parsed = JSON.parse(current.json_metadata || '{}');
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) currentMeta = parsed;
        } catch (_) { currentMeta = {}; }

        // ── 2. Resolve new field values — anything omitted keeps its on-chain value ──
        const newTitle = (title !== undefined && title !== null) ? String(title) : String(current.title || '');

        let newMeta = currentMeta;
        if (jsonMetadata !== undefined && jsonMetadata !== null) {
            let patchMeta = jsonMetadata;
            if (typeof patchMeta === 'string') {
                try { patchMeta = JSON.parse(patchMeta); } catch (_) { patchMeta = {}; }
            }
            if (!patchMeta || typeof patchMeta !== 'object' || Array.isArray(patchMeta)) patchMeta = {};
            newMeta = metadataMerge ? { ...currentMeta, ...patchMeta } : patchMeta;
        }

        // Tag conveniences — applied on top of the resolved metadata so callers
        // can flip a single tag (e.g. 'deleted') without reading tags first.
        if ((Array.isArray(addTags) && addTags.length) || (Array.isArray(removeTags) && removeTags.length)) {
            const baseTags = Array.isArray(newMeta.tags)
                ? newMeta.tags.filter(t => typeof t === 'string')
                : [];
            const removeSet = new Set((removeTags || []).map(t => String(t).toLowerCase().trim()));
            const seen = new Set();
            const outTags = [];
            for (const t of baseTags) {
                const v = String(t).toLowerCase().trim();
                if (!v || removeSet.has(v) || seen.has(v)) continue;
                seen.add(v);
                outTags.push(t);
            }
            for (const t of (addTags || [])) {
                const v = String(t).toLowerCase().trim();
                if (!v || removeSet.has(v) || seen.has(v)) continue;
                seen.add(v);
                outTags.push(v);
            }
            newMeta = { ...newMeta, tags: outTags };
        }

        const newBody = (body !== undefined && body !== null && String(body).length > 0)
            ? String(body)
            : currentBody;

        const bodyChanged = newBody !== currentBody;
        const titleChanged = newTitle !== String(current.title || '');
        const metaChanged = JSON.stringify(newMeta) !== JSON.stringify(currentMeta);
        if (!bodyChanged && !titleChanged && !metaChanged) {
            return { unchanged: true };
        }

        // ── 3. Body wire format: dmp patch when provably safe AND smaller.
        //       comment_operation::validate() requires a non-empty body even
        //       on edits, so metadata-only updates resend the current body.
        let bodyToSend = newBody;
        let usedPatch = false;
        if (bodyChanged) {
            const patch = makeContentEditPatch(currentBody, newBody);
            if (patch && patch.length < newBody.length) {
                bodyToSend = patch;
                usedPatch = true;
            }
        }

        // ── 4. Re-broadcast with identical identity coordinates = edit.
        //       parent_author/parent_permlink can never change on HIVE-style
        //       chains, so they are always taken from the on-chain version.
        const op = {
            author: '' + normalizedAuthor,
            body: '' + bodyToSend,
            json_metadata: '' + JSON.stringify(newMeta),
            parent_author: '' + (current.parent_author || ''),
            parent_permlink: '' + (current.parent_permlink || ''),
            permlink: '' + permlink,
            title: '' + newTitle,
        };

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAuthor, 'posting');
        const result = await this.proxy._broadcastOperations([['comment', op]], key);

        // ── Post-broadcast: cache hygiene + listener notification, mirroring
        //    the comment()/deleteComment() channels so pages can react. ──
        try {
            await this._invalidateAfterBroadcast(
                [['comment', { ...op }]],
                { account: normalizedAuthor, keyType: 'posting' }
            );
        } catch (_) { /* opportunistic cache hygiene */ }

        if (this.proxy.eventEmitter) {
            const isPost = (current.parent_author || '') === '';
            try {
                this.proxy.eventEmitter.emit('content_updated', {
                    author: normalizedAuthor,
                    permlink,
                    parentAuthor: current.parent_author || '',
                    parentPermlink: current.parent_permlink || '',
                    title: newTitle,
                    body: newBody,           // resolved FULL body (never the patch)
                    jsonMetadata: newMeta,   // resolved merged metadata (object)
                    isPost,
                    usedPatch,
                });
            } catch (_) {}
        }

        return result;
    }

    /**
     * Create a new account
     * @param {object} params
     */
    async accountCreate(params) {
        const { fee, creator, newAccountName, owner, active, posting, memoKey, jsonMetadata = '{}' } = params;
        const normalizedCreator = normalizeAccount(creator);
        const normalizedNewAccount = normalizeAccount(newAccountName);

        if (!normalizedCreator || !normalizedNewAccount) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedCreator, 'active');
        return this._send(
            [['account_create', {
                fee: translateAssetToChain(fee),
                creator: normalizedCreator,
                new_account_name: normalizedNewAccount,
                owner,
                active,
                posting,
                memo_key: memoKey,
                json_metadata: typeof jsonMetadata === 'string' ? jsonMetadata : JSON.stringify(jsonMetadata)
            }]],
            key,
            { account: normalizedCreator, keyType: 'active' }
        );
    }

    /**
     * Create account with delegation
     */
    async accountCreateWithDelegation(params) {
        const { fee, delegation, creator, newAccountName, owner, active, posting, memoKey, jsonMetadata = '{}', extensions = [] } = params;
        const normalizedCreator = normalizeAccount(creator);
        const normalizedNewAccount = normalizeAccount(newAccountName);

        if (!normalizedCreator || !normalizedNewAccount) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedCreator, 'active');
        return this._send(
            [['account_create_with_delegation', {
                fee: translateAssetToChain(fee),
                delegation: translateAssetToChain(delegation),
                creator: normalizedCreator,
                new_account_name: normalizedNewAccount,
                owner,
                active,
                posting,
                memo_key: memoKey,
                json_metadata: typeof jsonMetadata === 'string' ? jsonMetadata : JSON.stringify(jsonMetadata),
                extensions
            }]],
            key,
            { account: normalizedCreator, keyType: 'active' }
        );
    }

    /**
     * Vote for a witness
     */
    async accountWitnessVote(account, witness, approve = true) {
        const normalizedAccount = normalizeAccount(account);
        const normalizedWitness = normalizeAccount(witness);

        if (!normalizedAccount || !normalizedWitness) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, 'active');
        return this._send(
            [['account_witness_vote', {
                account: normalizedAccount,
                witness: normalizedWitness,
                approve
            }]], key,
            { account: normalizedAccount, keyType: 'active' });
    }

    /**
     * Set witness proxy
     */
    async accountWitnessProxy(account, proxy) {
        const normalizedAccount = normalizeAccount(account);
        const normalizedProxy = proxy ? normalizeAccount(proxy) : '';

        if (!normalizedAccount) {
            throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, 'active');
        return this._send(
            [['account_witness_proxy', {
                account: normalizedAccount,
                proxy: normalizedProxy
            }]], key,
            { account: normalizedAccount, keyType: 'active' });
    }

    /**
     * Update witness
     */
    async witnessUpdate(params) {
        const { owner, url, blockSigningKey, props, fee } = params;
        const normalizedOwner = normalizeAccount(owner);

        if (!normalizedOwner) {
            throw new PixaAPIError('Invalid owner account', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        const chainProps = props ? { ...props } : {};
        if (chainProps.account_creation_fee) {
            chainProps.account_creation_fee = translateAssetToChain(chainProps.account_creation_fee);
        }
        return this._send(
            [['witness_update', {
                owner: normalizedOwner,
                url,
                block_signing_key: blockSigningKey,
                props: chainProps,
                fee: translateAssetToChain(fee)
            }]],
            key,
            { account: normalizedOwner, keyType: 'active' }
        );
    }

    /**
     * Set withdraw vesting route (for power down distribution)
     */
    async setWithdrawVestingRoute(fromAccount, toAccount, percent, autoVest = false) {
        const normalizedFrom = normalizeAccount(fromAccount);
        const normalizedTo = normalizeAccount(toAccount);

        if (!normalizedFrom || !normalizedTo) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['set_withdraw_vesting_route', {
                from_account: normalizedFrom,
                to_account: normalizedTo,
                percent, // 0-10000 (basis points)
                auto_vest: autoVest
            }]],
            key,
            { account: normalizedFrom, keyType: 'active' }
        );
    }

    /**
     * Create limit order on internal market
     * @param {object} params
     * @param {string} params.owner
     * @param {number} params.orderId
     * @param {string} params.amountToSell - e.g. "100.000 PIXA"
     * @param {string} params.minToReceive - the other asset, e.g. "0.079 PXS"
     * @param {boolean} [params.fillOrKill=false] - filled whole at once, or refused
     * @param {string} [params.expiration] - 27 days from now by default
     * @returns {Promise<object>}
     */
    async limitOrderCreate(params) {
        const { owner, orderId, amountToSell, minToReceive, fillOrKill = false, expiration } = params;
        const normalizedOwner = normalizeAccount(owner);

        if (!normalizedOwner) {
            throw new PixaAPIError('Invalid owner account', 'INVALID_ACCOUNT');
        }
        if (!VALIDATORS.safe_asset(amountToSell) || !VALIDATORS.safe_asset(minToReceive)) {
            throw new PixaAPIError('Invalid amount format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        return this._send(
            [['limit_order_create', {
                owner: normalizedOwner,
                orderid: orderId,
                amount_to_sell: translateAssetToChain(amountToSell),
                min_to_receive: translateAssetToChain(minToReceive),
                fill_or_kill: fillOrKill,
                expiration: expiration || new Date(Date.now() + LIMIT_ORDER_LIFETIME_MS).toISOString().slice(0, -5)
            }]],
            key,
            { account: normalizedOwner, keyType: 'active' }
        );
    }

    /**
     * Cancel limit order
     */
    async limitOrderCancel(owner, orderId) {
        const normalizedOwner = normalizeAccount(owner);

        if (!normalizedOwner) {
            throw new PixaAPIError('Invalid owner account', 'INVALID_ACCOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        return this._send(
            [['limit_order_cancel', {
                owner: normalizedOwner,
                orderid: orderId
            }]], key,
            { account: normalizedOwner, keyType: 'active' });
    }

    /**
     * Convert PXA to PXS
     */
    async convertPixa(owner, amount, requestId) {
        const normalizedOwner = normalizeAccount(owner);

        if (!normalizedOwner) {
            throw new PixaAPIError('Invalid owner account', 'INVALID_ACCOUNT');
        }

        // SECURITY FIX (v3.5.2): Validate amount format before broadcasting
        if (!VALIDATORS.safe_asset(amount)) {
            throw new PixaAPIError('Invalid amount format', 'INVALID_AMOUNT');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        return this._send(
            [['convert', {
                owner: normalizedOwner,
                amount: translateAssetToChain(amount),
                requestid: requestId
            }]],
            key,
            { account: normalizedOwner, keyType: 'active' }
        );
    }

    /**
     * Send raw operations
     * @param {Array} operations - Array of [opType, opData] tuples
     * @param {YOLOBuffer|PrivateKey|string} key - Private key for signing.
     *        A WIF string used to be turned into a PrivateKey HERE and then
     *        passed on as "caller-owned", so it was never zeroed;
     *        _send now derives (and zeros) it itself.
     */
    async sendOperations(operations, key) {
        return this._send(operations, key);
    }

    // ========================================================================
    // Additional Broadcast Operations (v4.1.0)
    // ========================================================================

    /**
     * Update account (v1 — legacy, still used for some authority changes)
     * @param {object} params
     */
    async accountUpdate(params) {
        const { account, owner, active, posting, memoKey, jsonMetadata = '{}' } = params;
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const requiresOwner = !!owner;
        const keyType = requiresOwner ? 'owner' : 'active';
        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, keyType);

        const op = { account: normalizedAccount };
        if (owner) op.owner = owner;
        if (active) op.active = active;
        if (posting) op.posting = posting;
        if (memoKey) op.memo_key = memoKey;
        op.json_metadata = typeof jsonMetadata === 'string' ? jsonMetadata : JSON.stringify(jsonMetadata);

        return this._send(
            [['account_update', op]], key,
            { account: normalizedAccount, keyType });
    }

    /**
     * Claim a discounted account creation token
     * @param {string} creator - Account claiming the token
     * @param {string} [fee='0.000 PIXA'] - Fee (usually 0 for RC-based claims)
     * @returns {Promise<object>}
     */
    async claimAccount(creator, fee = '0.000 PIXA') {
        const normalizedCreator = normalizeAccount(creator);
        if (!normalizedCreator) throw new PixaAPIError('Invalid creator', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedCreator, 'active');
        return this._send(
            [['claim_account', {
                creator: normalizedCreator,
                fee: translateAssetToChain(fee),
                extensions: []
            }]],
            key,
            { account: normalizedCreator, keyType: 'active' }
        );
    }

    /**
     * Create an account using a previously claimed token
     * @param {object} params
     * @returns {Promise<object>}
     */
    async createClaimedAccount(params) {
        const { creator, newAccountName, owner, active, posting, memoKey, jsonMetadata = '{}', extensions = [] } = params;
        const normalizedCreator = normalizeAccount(creator);
        const normalizedNew = normalizeAccount(newAccountName);
        if (!normalizedCreator || !normalizedNew) throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedCreator, 'active');
        return this._send(
            [['create_claimed_account', {
                creator: normalizedCreator,
                new_account_name: normalizedNew,
                owner, active, posting,
                memo_key: memoKey,
                json_metadata: typeof jsonMetadata === 'string' ? jsonMetadata : JSON.stringify(jsonMetadata),
                extensions
            }]],
            key,
            { account: normalizedCreator, keyType: 'active' }
        );
    }

    /**
     * Collateralized convert (convert PIXA to PXS with PIXA collateral)
     * @param {string} owner
     * @param {string} amount - Amount to convert
     * @param {number} requestId
     * @returns {Promise<object>}
     */
    async collateralizedConvert(owner, amount, requestId) {
        const normalizedOwner = normalizeAccount(owner);
        if (!normalizedOwner) throw new PixaAPIError('Invalid owner', 'INVALID_ACCOUNT');
        if (!VALIDATORS.safe_asset(amount)) throw new PixaAPIError('Invalid amount format', 'INVALID_AMOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        return this._send(
            [['collateralized_convert', {
                owner: normalizedOwner,
                requestid: requestId,
                amount: translateAssetToChain(amount)
            }]],
            key,
            { account: normalizedOwner, keyType: 'active' }
        );
    }

    /**
     * Create limit order (v2 — uses exchange_rate instead of min_to_receive)
     * @param {object} params
     * @returns {Promise<object>}
     */
    async limitOrderCreate2(params) {
        const { owner, orderId, amountToSell, exchangeRate, fillOrKill = false, expiration } = params;
        const normalizedOwner = normalizeAccount(owner);
        if (!normalizedOwner) throw new PixaAPIError('Invalid owner', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        return this._send(
            [['limit_order_create2', {
                owner: normalizedOwner,
                orderid: orderId,
                amount_to_sell: translateAssetToChain(amountToSell),
                exchange_rate: {
                    base: translateAssetToChain(exchangeRate.base),
                    quote: translateAssetToChain(exchangeRate.quote)
                },
                fill_or_kill: fillOrKill,
                expiration: expiration || new Date(Date.now() + LIMIT_ORDER_LIFETIME_MS).toISOString().slice(0, -5)
            }]],
            key,
            { account: normalizedOwner, keyType: 'active' }
        );
    }

    /**
     * Publish a price feed (witnesses only)
     * @param {string} publisher - Witness account
     * @param {object} exchangeRate - { base: "0.500 PXS", quote: "1.000 PIXA" }
     * @returns {Promise<object>}
     */
    async feedPublish(publisher, exchangeRate) {
        const normalizedPublisher = normalizeAccount(publisher);
        if (!normalizedPublisher) throw new PixaAPIError('Invalid publisher', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedPublisher, 'active');
        return this._send(
            [['feed_publish', {
                publisher: normalizedPublisher,
                exchange_rate: {
                    base: translateAssetToChain(exchangeRate.base),
                    quote: translateAssetToChain(exchangeRate.quote)
                }
            }]],
            key,
            { account: normalizedPublisher, keyType: 'active' }
        );
    }

    /**
     * Set witness properties (modern witness configuration, op #42).
     *
     * Uses dpixa's `utils.buildWitnessUpdateOp(owner, props)` to build the
     * fully-serialized operation from a friendly props object. The builder
     * runs each value through the matching dpixa `Types` serializer and
     * produces the on-chain `[[key, hex_bytes], …]` flat-map shape the
     * chain expects.
     *
     * The built op is then handed to `sendOperations` directly. We bypass
     * `_send` because:
     *   - `_send`'s online shortcut would route single ops through
     *     `client.broadcast.witnessSetProperties` (a builder helper that
     *     would re-process our already-built op)
     *   - the queue's drain path does the same auto-routing when offline
     *
     * @param {string} owner — Witness account
     * @param {object} props — Friendly object, e.g.
     *   {
     *     key:                  "STM...",                      // optional new signing key
     *     account_creation_fee: "0.000 PIXA",
     *     maximum_block_size:   131072,
     *     pxs_interest_rate:    0,                              // uint16 basis points
     *     pxs_exchange_rate:    { base: "1.000 PXS", quote: "1.000 PIXA" },
     *     url:                  "https://my-witness.example"   // optional
     *   }
     * @returns {Promise<object>}
     */
    async witnessSetProperties(owner, props) {
        const normalizedOwner = normalizeAccount(owner);
        if (!normalizedOwner) throw new PixaAPIError('Invalid owner', 'INVALID_ACCOUNT');
        if (!props || typeof props !== 'object' || Array.isArray(props)) {
            throw new PixaAPIError('props must be a plain object', 'INVALID_PROPS');
        }
        if (!utils || typeof utils.buildWitnessUpdateOp !== 'function') {
            throw new PixaAPIError(
                'utils.buildWitnessUpdateOp is not available on dpixa',
                'NOT_SUPPORTED'
            );
        }

        // Translate display-symbol assets (PIXA/PXS/PXP) to their on-chain
        // counterparts (TESTS/TBD/VESTS) before the props reach dpixa's
        // serializer. Every other broadcast method in this file does this
        // via translateAssetToChain() — we have to do it here too because
        // dpixa's Asset.from(…).steem_symbols() emits STEEM/SBD (stock
        // Steem mapping), which is NOT what the fork's chain expects.
        //
        // Symbols of properties we know about:
        //   account_creation_fee → Asset
        //   pxs_exchange_rate    → Price (= Asset base + Asset quote)
        //   pxs_interest_rate, maximum_block_size → numeric, no translation
        //   url, key             → no translation
        const chainProps = { ...props };
        if (chainProps.account_creation_fee) {
            chainProps.account_creation_fee = translateAssetToChain(chainProps.account_creation_fee);
        }
        if (chainProps.pxs_exchange_rate
            && typeof chainProps.pxs_exchange_rate === 'object') {
            const r = chainProps.pxs_exchange_rate;
            chainProps.pxs_exchange_rate = {
                base:  r.base  ? translateAssetToChain(r.base)  : r.base,
                quote: r.quote ? translateAssetToChain(r.quote) : r.quote
            };
        }

        // Build the fully-serialized op via dpixa. Returns
        // ["witness_set_properties", { owner, props: [[k, hex], …], extensions: [] }]
        const builtOp = utils.buildWitnessUpdateOp(normalizedOwner, chainProps);

        // Touch session activity so the auto-lock timer doesn't fire mid-broadcast.
        this.proxy.sessionManager?.touchActivity?.();

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        // preferConvenience:false — the op is already built; the
        // witnessSetProperties helper would re-process it.
        return this.proxy._broadcastOperations([builtOp], key, { preferConvenience: false });
    }

    // --- Escrow Operations ---

    /**
     * Initiate an escrow transfer
     * @param {object} params
     * @returns {Promise<object>}
     */
    async escrowTransfer(params) {
        const { from, to, agent, escrowId, pxsFee, pixaFee, ratificationDeadline, escrowExpiration, jsonMeta = '{}', amount } = params;
        const normalizedFrom = normalizeAccount(from);
        const normalizedTo = normalizeAccount(to);
        const normalizedAgent = normalizeAccount(agent);
        if (!normalizedFrom || !normalizedTo || !normalizedAgent) throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedFrom, 'active');
        return this._send(
            [['escrow_transfer', {
                from: normalizedFrom,
                to: normalizedTo,
                agent: normalizedAgent,
                escrow_id: escrowId,
                hbd_amount: translateAssetToChain(pxsFee || '0.000 PXS'),
                hive_amount: translateAssetToChain(amount || '0.000 PIXA'),
                fee: translateAssetToChain(pixaFee || '0.000 PIXA'),
                ratification_deadline: ratificationDeadline,
                escrow_expiration: escrowExpiration,
                json_meta: typeof jsonMeta === 'string' ? jsonMeta : JSON.stringify(jsonMeta)
            }]],
            key,
            { account: normalizedFrom, keyType: 'active' }
        );
    }

    /**
     * Approve an escrow transaction
     * @param {object} params
     * @returns {Promise<object>}
     */
    async escrowApprove(params) {
        const { from, to, agent, who, escrowId, approve = true } = params;
        const normalizedWho = normalizeAccount(who);
        if (!normalizedWho) throw new PixaAPIError('Invalid who parameter', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedWho, 'active');
        return this._send(
            [['escrow_approve', {
                from: normalizeAccount(from),
                to: normalizeAccount(to),
                agent: normalizeAccount(agent),
                who: normalizedWho,
                escrow_id: escrowId,
                approve
            }]],
            key,
            { account: normalizedWho, keyType: 'active' }
        );
    }

    /**
     * Dispute an escrow
     * @param {object} params
     * @returns {Promise<object>}
     */
    async escrowDispute(params) {
        const { from, to, agent, who, escrowId } = params;
        const normalizedWho = normalizeAccount(who);
        if (!normalizedWho) throw new PixaAPIError('Invalid who parameter', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedWho, 'active');
        return this._send(
            [['escrow_dispute', {
                from: normalizeAccount(from),
                to: normalizeAccount(to),
                agent: normalizeAccount(agent),
                who: normalizedWho,
                escrow_id: escrowId
            }]],
            key,
            { account: normalizedWho, keyType: 'active' }
        );
    }

    /**
     * Release funds from escrow
     * @param {object} params
     * @returns {Promise<object>}
     */
    async escrowRelease(params) {
        const { from, to, agent, who, receiver, escrowId, pxsAmount, pixaAmount } = params;
        const normalizedWho = normalizeAccount(who);
        if (!normalizedWho) throw new PixaAPIError('Invalid who parameter', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedWho, 'active');
        return this._send(
            [['escrow_release', {
                from: normalizeAccount(from),
                to: normalizeAccount(to),
                agent: normalizeAccount(agent),
                who: normalizedWho,
                receiver: normalizeAccount(receiver),
                escrow_id: escrowId,
                hbd_amount: translateAssetToChain(pxsAmount || '0.000 PXS'),
                hive_amount: translateAssetToChain(pixaAmount || '0.000 PIXA')
            }]],
            key,
            { account: normalizedWho, keyType: 'active' }
        );
    }

    // --- Proposal / DAO Operations ---

    /**
     * Create a proposal (DAO)
     * @param {object} params
     * @returns {Promise<object>}
     */
    async createProposal(params) {
        const { creator, receiver, startDate, endDate, dailyPay, subject, permlink, extensions = [] } = params;
        const normalizedCreator = normalizeAccount(creator);
        const normalizedReceiver = normalizeAccount(receiver);
        if (!normalizedCreator || !normalizedReceiver) throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedCreator, 'active');
        return this._send(
            [['create_proposal', {
                creator: normalizedCreator,
                receiver: normalizedReceiver,
                start_date: startDate,
                end_date: endDate,
                daily_pay: translateAssetToChain(dailyPay),
                subject,
                permlink,
                extensions
            }]],
            key,
            { account: normalizedCreator, keyType: 'active' }
        );
    }

    /**
     * Update an existing proposal.
     *
     * Hive's update_proposal op requires creator, proposal_id, daily_pay,
     * subject, permlink, and extensions on every call. You can only LOWER
     * daily_pay (never raise it). Changing end_date is done through the
     * extensions variant tag 1 (update_proposal_end_date), not a top-level
     * field on the op.
     *
     * When not changing a field, pass the current value from the existing
     * proposal so the op round-trips unchanged.
     *
     * @param {object} params
     * @param {number|string} params.proposalId - Proposal id (NOT the internal `id`, use `proposal_id`)
     * @param {string} params.creator          - Proposal creator (must sign with active)
     * @param {string} [params.dailyPay]       - Formatted asset, e.g. '3.000 PXS'. Omit → '0.000 PXS'
     * @param {string} [params.subject]        - Proposal subject
     * @param {string} [params.permlink]       - Creator-owned post permlink
     * @param {string} [params.endDate]        - ISO date string; travels in extensions
     * @param {Array}  [params.extensions=[]]  - Additional extensions (merged with end_date variant)
     * @returns {Promise<object>}
     */
    async updateProposal(params) {
        const { proposalId, creator, dailyPay, subject, permlink, endDate, extensions = [] } = params;
        const normalizedCreator = normalizeAccount(creator);
        if (!normalizedCreator) throw new PixaAPIError('Invalid creator', 'INVALID_ACCOUNT');
        if (proposalId === undefined || proposalId === null) {
            throw new PixaAPIError('proposalId is required', 'INVALID_PARAMS');
        }

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedCreator, 'active');

        // end_date travels in the op's extensions as variant tag 1
        // (update_proposal_end_date). Never as a top-level op field.
        const opExtensions = Array.isArray(extensions) ? [...extensions] : [];
        if (endDate) {
            opExtensions.push([1, { end_date: endDate }]);
        }

        const op = {
            proposal_id: proposalId,
            creator: normalizedCreator,
            daily_pay: translateAssetToChain(dailyPay || '0.000 PXS'),
            subject: subject || '',
            permlink: permlink || '',
            extensions: opExtensions
        };

        return this._send(
            [['update_proposal', op]], key,
            { account: normalizedCreator, keyType: 'active' });
    }

    /**
     * Vote on proposals (approve or unapprove)
     * @param {string} voter
     * @param {number[]} proposalIds - Array of proposal IDs
     * @param {boolean} approve - true to approve, false to remove approval
     * @returns {Promise<object>}
     */
    async updateProposalVotes(voter, proposalIds, approve = true) {
        const normalizedVoter = normalizeAccount(voter);
        if (!normalizedVoter) throw new PixaAPIError('Invalid voter', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedVoter, 'active');
        return this._send(
            [['update_proposal_votes', {
                voter: normalizedVoter,
                proposal_ids: proposalIds,
                approve,
                extensions: []
            }]], key,
            { account: normalizedVoter, keyType: 'active' });
    }

    /**
     * Remove a proposal
     * @param {string} proposalOwner
     * @param {number[]} proposalIds - Array of proposal IDs to remove
     * @returns {Promise<object>}
     */
    async removeProposal(proposalOwner, proposalIds) {
        const normalizedOwner = normalizeAccount(proposalOwner);
        if (!normalizedOwner) throw new PixaAPIError('Invalid owner', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedOwner, 'active');
        return this._send(
            [['remove_proposal', {
                proposal_owner: normalizedOwner,
                proposal_ids: proposalIds,
                extensions: []
            }]], key,
            { account: normalizedOwner, keyType: 'active' });
    }

    // --- Account Recovery Operations ---

    /**
     * Request account recovery
     * @param {string} recoveryAccount - The account's recovery partner
     * @param {string} accountToRecover - Account being recovered
     * @param {object} newOwnerAuthority - New owner authority object
     * @returns {Promise<object>}
     */
    async requestAccountRecovery(recoveryAccount, accountToRecover, newOwnerAuthority) {
        const normalizedRecovery = normalizeAccount(recoveryAccount);
        const normalizedTarget = normalizeAccount(accountToRecover);
        if (!normalizedRecovery || !normalizedTarget) throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedRecovery, 'active');
        return this._send(
            [['request_account_recovery', {
                recovery_account: normalizedRecovery,
                account_to_recover: normalizedTarget,
                new_owner_authority: newOwnerAuthority,
                extensions: []
            }]], key,
            { account: normalizedRecovery, keyType: 'active' });
    }

    /**
     * Complete account recovery (must be done within 24h of request)
     * @param {string} accountToRecover
     * @param {object} newOwnerAuthority
     * @param {object} recentOwnerAuthority
     * @returns {Promise<object>}
     */
    async recoverAccount(accountToRecover, newOwnerAuthority, recentOwnerAuthority) {
        const normalizedTarget = normalizeAccount(accountToRecover);
        if (!normalizedTarget) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        // Recovery uses the NEW owner key
        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedTarget, 'owner');
        return this._send(
            [['recover_account', {
                account_to_recover: normalizedTarget,
                new_owner_authority: newOwnerAuthority,
                recent_owner_authority: recentOwnerAuthority,
                extensions: []
            }]], key,
            { account: normalizedTarget, keyType: 'owner' });
    }

    /**
     * Change account's recovery partner
     * @param {string} accountToRecover
     * @param {string} newRecoveryAccount
     * @returns {Promise<object>}
     */
    async changeRecoveryAccount(accountToRecover, newRecoveryAccount) {
        const normalizedTarget = normalizeAccount(accountToRecover);
        const normalizedRecovery = normalizeAccount(newRecoveryAccount);
        if (!normalizedTarget) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedTarget, 'owner');
        return this._send(
            [['change_recovery_account', {
                account_to_recover: normalizedTarget,
                new_recovery_account: normalizedRecovery || '',
                extensions: []
            }]], key,
            { account: normalizedTarget, keyType: 'owner' });
    }

    /**
     * Decline voting rights (irreversible)
     * @param {string} account
     * @param {boolean} decline - true to decline, false to cancel (within timelock)
     * @returns {Promise<object>}
     */
    async declineVotingRights(account, decline = true) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, 'owner');
        return this._send(
            [['decline_voting_rights', {
                account: normalizedAccount,
                decline
            }]], key,
            { account: normalizedAccount, keyType: 'owner' });
    }

    // ========================================================================
    // Raw broadcast passthroughs (v4.3.0)
    // ========================================================================
    // For pre-signed transactions (e.g. from Hive Keychain, external signers,
    // or sessionless flows). These bypass key management, _send's cache
    // invalidation, and the offline queue — the caller is responsible for
    // signing, for understanding what they're broadcasting, and for retrying
    // on failure. Use _send (via the op-specific methods above) whenever
    // possible; fall back to these only when a pre-signed tx is unavoidable.
    // ========================================================================

    /**
     * Broadcast a pre-signed transaction
     * (condenser_api.broadcast_transaction). Returns when the node has
     * accepted the tx into the mempool, NOT when it has been included in a
     * block. The returned shape is typically `{}` on success.
     *
     * @param {object} tx - Full signed transaction:
     *   { ref_block_num, ref_block_prefix, expiration, operations,
     *     extensions, signatures }
     * @returns {Promise<object>}
     */
    async broadcastTransaction(tx) {
        if (!tx || !Array.isArray(tx.operations) || !Array.isArray(tx.signatures)) {
            throw new PixaAPIError('broadcastTransaction requires a fully-signed transaction', 'INVALID_TX');
        }
        try {
            return await this.proxy.client.call('condenser_api', 'broadcast_transaction', [tx]);
        } catch (e) {
            console.warn('[BroadcastAPI] broadcast_transaction failed:', e.message);
            throw e;
        }
    }

    /**
     * Broadcast a pre-signed transaction and wait synchronously for it to be
     * included in a block (condenser_api.broadcast_transaction_synchronous).
     * Returns { id, block_num, trx_num, expired }.
     *
     * @param {object} tx - Full signed transaction
     * @returns {Promise<{id:string, block_num:number, trx_num:number, expired:boolean}>}
     */
    async broadcastTransactionSynchronous(tx) {
        if (!tx || !Array.isArray(tx.operations) || !Array.isArray(tx.signatures)) {
            throw new PixaAPIError('broadcastTransactionSynchronous requires a fully-signed transaction', 'INVALID_TX');
        }
        try {
            return await this.proxy.client.call('condenser_api', 'broadcast_transaction_synchronous', [tx]);
        } catch (e) {
            console.warn('[BroadcastAPI] broadcast_transaction_synchronous failed:', e.message);
            throw e;
        }
    }

    /**
     * Broadcast via network_broadcast_api (AppBase namespace). Functionally
     * equivalent to broadcastTransaction but uses the modern namespace.
     * Some nodes disable one or the other; this gives callers a choice.
     * @param {object} tx
     * @returns {Promise<object>}
     */
    async networkBroadcastTransaction(tx) {
        if (!tx || !Array.isArray(tx.operations) || !Array.isArray(tx.signatures)) {
            throw new PixaAPIError('networkBroadcastTransaction requires a fully-signed transaction', 'INVALID_TX');
        }
        try {
            return await this.proxy.client.call('network_broadcast_api', 'broadcast_transaction', {
                trx: tx
            });
        } catch (e) {
            console.warn('[BroadcastAPI] network_broadcast_api.broadcast_transaction failed:', e.message);
            throw e;
        }
    }

    // ========================================================================
    // Offline / multi-signature transaction toolkit (v4.6)
    //
    // These helpers let a value-bearing operation be built once, signed
    // independently by several co-signers on different machines, and broadcast
    // only after enough signatures are gathered. They back the treasury bulk
    // PXP transfer dialog (Create → Sign → Broadcast) and the @initminer bulk
    // account-creation tool.
    //
    // Design notes:
    //   • The signed digest covers { ref_block_num, ref_block_prefix,
    //     expiration, operations, extensions } — NOT the signatures array — so
    //     every co-signer must sign the SAME envelope. prepareTransaction()
    //     freezes that envelope; it travels verbatim inside the shared JSON.
    //   • Signature order is irrelevant to the node; mergeSignedTransactions()
    //     just unions and de-duplicates.
    //   • All dpixa crypto is feature-detected. A dpixa build lacking the
    //     low-level signing primitive yields a clear NOT_SUPPORTED error rather
    //     than a silently-wrong signature. (The fork's convenience broadcasters
    //     are preferred elsewhere precisely because low-level serialization has
    //     been finicky — offline multisig has no alternative to a shared digest,
    //     so verify on a testnet before trusting it with real value.)
    //   • The chain caps how far `expiration` may sit in the future (commonly
    //     1 hour). A signing session must complete inside that window or the
    //     prepared transaction has to be regenerated.
    // ========================================================================

    /** Build a { weight_threshold, account_auths, key_auths } authority from a single key. */
    authorityFromKey(publicKey, weight = 1) {
        return { weight_threshold: weight, account_auths: [], key_auths: [[publicKey, weight]] };
    }

    /**
     * Build an unsigned `transfer` operation tuple, amount translated to its
     * on-chain symbol. `amountDisplay` is a display asset string, e.g.
     * "12.500000 PXP" or "3.000 PXA" (PXP→VESTS, PXA→TESTS, PXS→TBD). A direct
     * Pixa-Power transfer therefore just passes a PXP amount here.
     * @returns {[string, object]}
     */
    buildTransferOp(from, to, amountDisplay, memo = '') {
        const nf = normalizeAccount(from);
        const nt = normalizeAccount(to);
        if (!nf || !nt) throw new PixaAPIError('Invalid transfer accounts', 'INVALID_ACCOUNT');
        return ['transfer', {
            from: nf,
            to: nt,
            amount: translateAssetToChain(amountDisplay),
            memo: typeof memo === 'string' ? memo : ''
        }];
    }

    /**
     * Build an unsigned `account_create` operation tuple. `fee` is a display
     * asset string (translated to chain symbol); `publicKeys` is
     * { owner, active, posting, memo } of address-prefixed public keys.
     * `translateAssetToChain` is idempotent for already-chain symbols, so a fee
     * fetched straight from chain props is also accepted.
     * @returns {[string, object]}
     */
    buildAccountCreateOp({ fee, creator, newAccountName, publicKeys, jsonMetadata = '{}' }) {
        const nc = normalizeAccount(creator);
        const nn = normalizeAccount(newAccountName);
        if (!nc || !nn) throw new PixaAPIError('Invalid account_create parameters', 'INVALID_ACCOUNT');
        if (!publicKeys || !publicKeys.owner || !publicKeys.active || !publicKeys.posting || !publicKeys.memo) {
            throw new PixaAPIError('account_create requires owner/active/posting/memo public keys', 'INVALID_KEYS');
        }
        return ['account_create', {
            fee: translateAssetToChain(fee || '0.000 PXA'),
            creator: nc,
            new_account_name: nn,
            owner: this.authorityFromKey(publicKeys.owner),
            active: this.authorityFromKey(publicKeys.active),
            posting: this.authorityFromKey(publicKeys.posting),
            memo_key: publicKeys.memo,
            json_metadata: typeof jsonMetadata === 'string' ? jsonMetadata : JSON.stringify(jsonMetadata || {})
        }];
    }

    /**
     * Assemble an UNSIGNED transaction envelope around the given operations,
     * pulling ref_block_num / ref_block_prefix / expiration from the current
     * head block. Prefers dpixa's own prepareTransaction (authoritative ref
     * math); falls back to a browser-safe manual build.
     *
     * @param {Array} operations - [[opName, opData], ...]
     * @param {object} [opts]
     * @param {number} [opts.expirationSeconds=3600] - Seconds until expiry.
     *        The chain rejects values beyond its maximum (usually 3600).
     * @returns {Promise<object>} { ref_block_num, ref_block_prefix, expiration,
     *          operations, extensions, signatures: [] }
     */
    async prepareTransaction(operations, opts = {}) {
        if (!Array.isArray(operations) || operations.length === 0) {
            throw new PixaAPIError('prepareTransaction requires at least one operation', 'INVALID_TX');
        }
        const expirationSeconds = Number(opts.expirationSeconds) > 0 ? Number(opts.expirationSeconds) : 3600;
        const client = this.proxy.client;

        if (client && client.broadcast && typeof client.broadcast.prepareTransaction === 'function') {
            try {
                const tx = await client.broadcast.prepareTransaction({ operations, extensions: [] });
                return {
                    ref_block_num: tx.ref_block_num,
                    ref_block_prefix: tx.ref_block_prefix,
                    expiration: tx.expiration,
                    operations: tx.operations || operations,
                    extensions: tx.extensions || [],
                    signatures: []
                };
            } catch (e) {
                console.warn('[BroadcastAPI] client.broadcast.prepareTransaction failed, falling back:', e.message);
            }
        }

        const props = await client.database.getDynamicGlobalProperties();
        const headNum = Number(props.head_block_number) || 0;
        const ref_block_num = headNum & 0xffff;
        // ref_block_prefix = little-endian uint32 of bytes 4..7 of head_block_id.
        const idHex = String(props.head_block_id || '');
        let ref_block_prefix = 0;
        if (idHex.length >= 16) {
            const le = idHex.slice(8, 16); // chars for bytes 4..7
            ref_block_prefix = (parseInt(le.slice(6, 8) + le.slice(4, 6) + le.slice(2, 4) + le.slice(0, 2), 16)) >>> 0;
        }
        const baseTime = new Date((props.time || new Date().toISOString().slice(0, -5)) + 'Z').getTime();
        const expiration = new Date(baseTime + expirationSeconds * 1000).toISOString().slice(0, -5);
        return { ref_block_num, ref_block_prefix, expiration, operations, extensions: [], signatures: [] };
    }

    /**
     * Sign an (unsigned or partially-signed) transaction with ONE key and
     * return a NEW transaction with that signature appended. Does not
     * broadcast; the input is not mutated. The WIF's secret bytes are zeroed on
     * the local PrivateKey copy afterwards.
     *
     * @param {object} tx - A prepared transaction envelope.
     * @param {string} wif - Signer's private key (active, for value ops).
     * @returns {object} tx clone with one extra signature.
     */
    signTransaction(tx, wif) {
        if (!PrivateKey || !cryptoUtils) {
            throw new PixaAPIError('dpixa crypto is not initialised yet', 'NOT_READY');
        }
        const key = privateKeyFromWif(wif);
        try {
            return this._signPrepared(tx, key);
        } finally {
            zeroPrivateKey(key);
        }
    }

    /**
     * Sign a prepared transaction with a PrivateKey INSTANCE (not zeroed here —
     * the caller owns it). Synchronous. Used by signTransaction() and by
     * PixaProxyAPI#_broadcastOperations in SIGN_THEN_SEND mode.
     *
     * @param {object} tx — prepared transaction envelope
     * @param {object} key — dpixa PrivateKey
     * @returns {object} tx clone with one extra signature
     * @private
     */
    _signPrepared(tx, key) {
        if (!tx || !Array.isArray(tx.operations)) {
            throw new PixaAPIError('signTransaction requires a prepared transaction', 'INVALID_TX');
        }
        if (!cryptoUtils) {
            throw new PixaAPIError('dpixa crypto is not initialised yet', 'NOT_READY');
        }
        const chainId = this.proxy.client && this.proxy.client.chainId;
        const clone = {
            ref_block_num: tx.ref_block_num,
            ref_block_prefix: tx.ref_block_prefix,
            expiration: tx.expiration,
            operations: tx.operations,
            extensions: Array.isArray(tx.extensions) ? tx.extensions : [],
            signatures: Array.isArray(tx.signatures) ? tx.signatures.slice() : []
        };
        try {
            if (typeof cryptoUtils.signTransaction === 'function') {
                // dpixa/dhive: returns a signed tx with signatures appended.
                const signed = cryptoUtils.signTransaction(clone, [key], chainId);
                if (signed && Array.isArray(signed.signatures)) {
                    return { ...clone, signatures: signed.signatures.slice() };
                }
                return clone; // some builds mutate in place and return void
            }
            if (typeof cryptoUtils.transactionDigest === 'function') {
                const digest = cryptoUtils.transactionDigest(clone, chainId);
                const sig = key.sign(digest);
                const sigStr = typeof sig.customToString === 'function' ? sig.customToString() : sig.toString();
                clone.signatures.push(sigStr);
                return clone;
            }
            throw new PixaAPIError(
                'This dpixa build exposes no transaction-signing primitive (cryptoUtils.signTransaction / transactionDigest); cannot sign offline.',
                'NOT_SUPPORTED'
            );
        } finally {
            // Nothing to zero here: `key` belongs to the caller (see signTransaction()).
        }
    }

    /**
     * Merge several copies of the SAME transaction (identical envelope, signed
     * by different co-signers) into one, unioning and de-duplicating signatures.
     * Throws if the envelopes differ (signatures over different digests cannot
     * be combined).
     *
     * @param {object[]} txs
     * @returns {object} merged transaction
     */
    mergeSignedTransactions(txs) {
        const list = (txs || []).filter(t => t && Array.isArray(t.operations));
        if (list.length === 0) throw new PixaAPIError('mergeSignedTransactions requires at least one transaction', 'INVALID_TX');
        const canon = (t) => JSON.stringify({
            r: t.ref_block_num, p: t.ref_block_prefix, e: t.expiration,
            o: t.operations, x: t.extensions || []
        });
        const base = list[0];
        const baseCanon = canon(base);
        const sigs = [];
        const seen = new Set();
        for (const t of list) {
            if (canon(t) !== baseCanon) {
                throw new PixaAPIError('Cannot merge: the uploaded transactions are not the same envelope (different operations, expiration, or reference block).', 'ENVELOPE_MISMATCH');
            }
            for (const s of (t.signatures || [])) {
                if (typeof s === 'string' && !seen.has(s)) { seen.add(s); sigs.push(s); }
            }
        }
        return {
            ref_block_num: base.ref_block_num,
            ref_block_prefix: base.ref_block_prefix,
            expiration: base.expiration,
            operations: base.operations,
            extensions: Array.isArray(base.extensions) ? base.extensions : [],
            signatures: sigs
        };
    }
}

// ============================================
// Auth API Group
// ============================================

class AuthAPI {
    constructor(proxy) { this.proxy = proxy; }

    isWif(key) {
        let pk = null;
        try {
            pk = privateKeyFromWif(key);
            return true;
        } catch (e) {
            return false;
        } finally {
            zeroPrivateKey(pk);
        }
    }

    toWif(username, password, role) {
        const pk = PrivateKey.fromLogin(username, password, role);
        try { return pk.toString(); } finally { zeroPrivateKey(pk); }
    }

    wifToPublic(wif) {
        const pk = privateKeyFromWif(wif);
        try { return pk.createPublic().toString(); } finally { zeroPrivateKey(pk); }
    }

    signMessage(message, wif) {
        const privateKey = privateKeyFromWif(wif);
        try {
            return privateKey.sign(cryptoUtils.sha256(message)).toString();
        } finally {
            zeroPrivateKey(privateKey);
        }
    }

    /**
     * v4.14.0: sign `message` as a logged-in account — the signature of
     * sha256(message) with the account's `keyType` key, 130 hex characters.
     *
     * The key is resolved like a broadcast's (KeyManager#requestKeyBuffer:
     * the session's key, or the PIN / key prompt when it is locked or
     * missing) and lives only inside PixaProxyAPI#_withPrivateKey. Nothing
     * is sent anywhere: the caller hands the signature to the service that
     * asked for it, which checks it against the account's authority on
     * chain (database_api.verify_signatures takes the same hash).
     *
     * `message` must be text the asking service defines and shows what is
     * agreed to. It cannot be passed off as a transaction: those are signed
     * over the 32-byte chain id followed by the serialized transaction, and
     * the chain id holds zero bytes, which a message here may not.
     *
     * @param {string} account - a logged-in account (the active one)
     * @param {string} message - what is signed, as text
     * @param {string} [keyType='posting']
     * @returns {Promise<string>} the signature, hex
     */
    async signMessageAs(account, message, keyType = 'posting') {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        if (typeof message !== 'string' || !message) throw new PixaAPIError('A message is required', 'INVALID_MESSAGE');
        // Text only: no bytes that could be read as "chain id + transaction".
        if (message.indexOf('\u0000') !== -1) throw new PixaAPIError('A message cannot contain a zero byte', 'INVALID_MESSAGE');
        if (!cryptoUtils) throw new PixaAPIError('dpixa crypto is not initialised yet', 'NOT_READY');
        const key = await this.proxy.keyManager.requestKeyBuffer(normalizedAccount, keyType);
        return this.proxy._withPrivateKey(key, (pk) => pk.sign(cryptoUtils.sha256(message)).toString());
    }

    verifySignature(message, signature, publicKey) {
        try {
            const sig = Signature.fromString(signature);
            const pubKey = PublicKey.fromString(publicKey);
            return sig.verify(cryptoUtils.sha256(message), pubKey);
        } catch (e) {
            return false;
        }
    }

    /**
     * Encode a memo for private messaging
     * @param {string} senderPrivateKey - Sender's private memo key (WIF)
     * @param {string} recipientPublicKey - Recipient's public memo key
     * @param {string} message - Message to encrypt
     * @returns {string} Encrypted memo (starts with #)
     */
    encodeMemo(senderPrivateKey, recipientPublicKey, message) {
        const privateKey = privateKeyFromWif(senderPrivateKey);
        try { return Memo.encode(privateKey, recipientPublicKey, message); }
        finally { zeroPrivateKey(privateKey); }
    }

    /**
     * Decode an encrypted memo
     * @param {string} recipientPrivateKey - Recipient's private memo key (WIF)
     * @param {string} encryptedMemo - Encrypted memo (starts with #)
     * @returns {string} Decrypted message
     */
    decodeMemo(recipientPrivateKey, encryptedMemo) {
        const privateKey = privateKeyFromWif(recipientPrivateKey);
        try { return Memo.decode(privateKey, encryptedMemo); }
        finally { zeroPrivateKey(privateKey); }
    }

    /**
     * Generate keys from username and password
     * @param {string} username
     * @param {string} password
     * @returns {object} Object with owner, active, posting, memo keys
     */
    generateKeys(username, password) {
        const normalizedUsername = normalizeAccount(username);
        const keys = {};
        for (const role of ['owner', 'active', 'posting', 'memo']) {
            const pk = PrivateKey.fromLogin(normalizedUsername, password, role);
            try {
                keys[role] = pk.toString();
                keys[`${role}Public`] = pk.createPublic().toString();
            } finally {
                zeroPrivateKey(pk);
            }
        }
        return keys;
    }

    /**
     * Generate a strong random master password for a NEW account. Every role
     * key is derived from it via generateKeys(); it must be shown to and stored
     * by the operator or the account is unrecoverable. Returns a base58 WIF
     * when dpixa can mint one from a seed, else a high-entropy hex string.
     */
    suggestMasterPassword() {
        const bytes = new Uint8Array(32);
        ((typeof globalThis !== 'undefined' && globalThis.crypto) || crypto).getRandomValues(bytes);
        let hex = '';
        for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
        bytes.fill(0);
        if (PrivateKey && typeof PrivateKey.fromSeed === 'function') {
            let pk = null;
            try { pk = PrivateKey.fromSeed(hex); return pk.toString(); }
            catch (_) { /* fall through */ }
            finally { zeroPrivateKey(pk); }
        }
        return 'P' + hex;
    }
}

// ============================================
// Formatter API Group
// ============================================

class FormatterAPI {
    constructor(proxy) { this.proxy = proxy; }

    reputation(rawReputation) {
        if (!rawReputation || rawReputation === 0) return 25;
        const neg = rawReputation < 0;
        const rep = Math.log10(Math.abs(rawReputation));
        let score = Math.max(rep - 9, 0) * 9 + 25;
        if (neg) score = 50 - score;
        return Math.round(score * 100) / 100;
    }

    vestToPixa(vestingShares, totalVestingShares, totalVestingFundPixa) {
        return (parseFloat(vestingShares) / parseFloat(totalVestingShares)) * parseFloat(totalVestingFundPixa);
    }

    pixaToVest(pixa, totalVestingShares, totalVestingFundPixa) {
        return (parseFloat(pixa) / parseFloat(totalVestingFundPixa)) * parseFloat(totalVestingShares);
    }

    /** @deprecated Use vestToPixa() */
    vestToSteem(...args) { return this.vestToPixa(...args); }
    /** @deprecated Use pixaToVest() */
    steemToVest(...args) { return this.pixaToVest(...args); }

    formatAsset(amount, symbol, precision = 3) {
        return `${parseFloat(amount).toFixed(precision)} ${symbol}`;
    }

    /**
     * Calculate vesting share price from dynamic global properties
     * @param {object} props - Dynamic global properties
     * @returns {Price}
     */
    getVestingSharePrice(props) {
        return getVestingSharePrice(props);
    }

    /**
     * Get effective vesting shares for an account
     * @param {object} account - Account object
     * @param {boolean} subtractDelegated - Subtract delegated VESTS
     * @param {boolean} addReceived - Add received VESTS
     * @returns {number}
     */
    getVests(account, subtractDelegated = true, addReceived = true) {
        return getVests(account, subtractDelegated, addReceived);
    }
}

// ============================================
// Blockchain API Group (with streaming)
// ============================================

class BlockchainAPI {
    constructor(proxy) {
        this.proxy = proxy;
        this.BLOCK_INTERVAL = 3000; // 3 seconds
    }

    async getBlockHeader(blockNum) {
        return this.proxy.client.database.getBlockHeader(blockNum);
    }

    async getBlock(blockNum) {
        return this.proxy.client.database.getBlock(blockNum);
    }

    async getTransaction(txId) {
        return this.proxy.client.database.getTransaction(txId);
    }

    async getTransactionHex(tx) {
        return this.proxy.client.call('condenser_api', 'get_transaction_hex', [tx]);
    }

    /**
     * Get current block number
     * @param {string} mode - 'irreversible' or 'latest'
     * @returns {Promise<number>}
     */
    async getCurrentBlockNum(mode = 'irreversible') {
        const props = await this.proxy.client.database.getDynamicGlobalProperties();
        if (mode === 'latest' || mode === BlockchainMode?.Latest) {
            return props.head_block_number;
        }
        return props.last_irreversible_block_num;
    }

    /**
     * Get current block header
     * @param {string} mode - 'irreversible' or 'latest'
     */
    async getCurrentBlockHeader(mode = 'irreversible') {
        const blockNum = await this.getCurrentBlockNum(mode);
        return this.getBlockHeader(blockNum);
    }

    /**
     * Get current full block
     * @param {string} mode - 'irreversible' or 'latest'
     */
    async getCurrentBlock(mode = 'irreversible') {
        const blockNum = await this.getCurrentBlockNum(mode);
        return this.getBlock(blockNum);
    }

    /**
     * Async generator for block numbers
     * @param {object} options - { from, to, mode }
     * @yields {number}
     */
    async *getBlockNumbers(options = {}) {
        const { from, to, mode = 'irreversible' } = options;

        let currentBlock = from !== undefined ? from : await this.getCurrentBlockNum(mode);
        const endBlock = to;

        while (true) {
            const headBlock = await this.getCurrentBlockNum(mode);

            while (currentBlock <= headBlock && (endBlock === undefined || currentBlock <= endBlock)) {
                yield currentBlock;
                currentBlock++;
            }

            if (endBlock !== undefined && currentBlock > endBlock) {
                return;
            }

            // Wait for next block
            await new Promise(resolve => setTimeout(resolve, this.BLOCK_INTERVAL));
        }
    }

    /**
     * Async generator for full blocks
     * @param {object} options - { from, to, mode }
     * @yields {SignedBlock}
     */
    async *getBlocks(options = {}) {
        for await (const blockNum of this.getBlockNumbers(options)) {
            const block = await this.getBlock(blockNum);
            if (block) {
                yield block;
            }
        }
    }

    /**
     * Async generator for operations (including virtual)
     * @param {object} options - { from, to, mode }
     * @yields {AppliedOperation}
     */
    async *getOperations(options = {}) {
        for await (const blockNum of this.getBlockNumbers(options)) {
            const ops = await this.proxy.blocks.getOpsInBlock(blockNum, false);
            for (const op of ops) {
                yield op;
            }
        }
    }

    /**
     * Get block number stream (Node.js Readable)
     * @param {object} options
     * @returns {ReadableStream}
     */
    getBlockNumberStream(options = {}) {
        const iterator = this.getBlockNumbers(options);
        return this._iteratorToStream(iterator);
    }

    /**
     * Get block stream (Node.js Readable)
     * @param {object} options
     * @returns {ReadableStream}
     */
    getBlockStream(options = {}) {
        const iterator = this.getBlocks(options);
        return this._iteratorToStream(iterator);
    }

    /**
     * Get operations stream (Node.js Readable)
     * @param {object} options
     * @returns {ReadableStream}
     */
    getOperationsStream(options = {}) {
        const iterator = this.getOperations(options);
        return this._iteratorToStream(iterator);
    }

    /**
     * Convert async iterator to readable stream
     * @private
     */
    _iteratorToStream(iterator) {
        // Check if we're in Node.js environment
        if (typeof require !== 'undefined') {
            try {
                const { Readable } = require('stream');
                return Readable.from(iterator);
            } catch (e) {
                console.warn('[BlockchainAPI] Stream conversion not available in browser');
            }
        }

        // Return the iterator itself if streams aren't available
        return iterator;
    }

    // ========================================================================
    // Signature inspection & replay guard (v4.3.0)
    // ========================================================================

    /**
     * Return the set of all public keys that could possibly sign for the
     * given transaction (condenser_api.get_potential_signatures). Useful
     * for multi-sig UX: show the user which keys MIGHT be asked for.
     *
     * @param {object} tx - Unsigned or partially-signed transaction
     * @returns {Promise<string[]>} Array of public keys
     */
    async getPotentialSignatures(tx) {
        if (!tx || !Array.isArray(tx.operations)) {
            throw new PixaAPIError('getPotentialSignatures requires a transaction', 'INVALID_TX');
        }
        try {
            return await this.proxy.client.call('condenser_api', 'get_potential_signatures', [tx]);
        } catch (e) {
            console.warn('[BlockchainAPI] get_potential_signatures failed:', e.message);
        }
        return [];
    }

    /**
     * Given a partially-signed transaction plus a set of available public
     * keys, return the minimal subset that must still sign
     * (condenser_api.get_required_signatures). Essential for multi-sig
     * coordination.
     *
     * @param {object}   tx
     * @param {string[]} availableKeys - Public keys the caller can sign with
     * @returns {Promise<string[]>}
     */
    async getRequiredSignatures(tx, availableKeys = []) {
        if (!tx || !Array.isArray(tx.operations)) {
            throw new PixaAPIError('getRequiredSignatures requires a transaction', 'INVALID_TX');
        }
        try {
            return await this.proxy.client.call('condenser_api', 'get_required_signatures', [tx, availableKeys]);
        } catch (e) {
            console.warn('[BlockchainAPI] get_required_signatures failed:', e.message);
        }
        return [];
    }

    /**
     * Check whether a transaction id is already known to the node's
     * mempool / recent history (condenser_api.is_known_transaction).
     * Returns true if the node has seen this trx id and it is still
     * within its dedup window. Use for idempotency guards on the offline
     * broadcast queue — avoids re-broadcasting a tx the node already accepted.
     *
     * @param {string} trxId - 40-char hex transaction id
     * @returns {Promise<boolean>}
     */
    async isKnownTransaction(trxId) {
        if (!trxId || typeof trxId !== 'string') return false;
        try {
            const result = await this.proxy.client.call('condenser_api', 'is_known_transaction', [trxId]);
            return Boolean(result);
        } catch (e) {
            console.warn('[BlockchainAPI] is_known_transaction failed:', e.message);
        }
        return false;
    }

    /**
     * Get transaction details via the modern account_history_api with the
     * optional `include_reversible` flag. Unlike the existing
     * getTransaction() (which uses dpixa's database client), this lets the
     * caller look up a tx that is still in a reversible block.
     *
     * @param {string}  trxId
     * @param {boolean} [includeReversible=false]
     * @returns {Promise<object|null>}
     */
    async getTransactionFromHistory(trxId, includeReversible = true) {
        if (!trxId) return null;
        try {
            return await this.proxy.client.call('account_history_api', 'get_transaction', {
                id: trxId,
                include_reversible: Boolean(includeReversible)
            });
        } catch (e) {
            console.warn('[BlockchainAPI] account_history_api.get_transaction failed:', e.message);
        }
        return null;
    }
}

// ============================================
// Resource Credits API Group
// ============================================

class ResourceCreditsAPI {
    constructor(proxy) { this.proxy = proxy; }

    async getResourceParams() {
        // rc.getResourceParams() — documented dpixa method
        return this.proxy.client.rc.getResourceParams();
    }

    async getResourcePool() {
        // rc.getResourcePool() — documented dpixa method
        return this.proxy.client.rc.getResourcePool();
    }

    async findRcAccounts(accounts) {
        const normalizedAccounts = accounts.map(acc => normalizeAccount(acc)).filter(acc => acc && acc.length > 0);
        // rc.findRCAccounts(usernames) — documented dpixa method
        return this.proxy.client.rc.findRCAccounts(normalizedAccounts);
    }

    /**
     * List RC accounts with pagination (rc_api.list_rc_accounts).
     * Complements findRcAccounts (which requires exact names).
     * @param {object} [params]
     * @param {string} [params.start=''] - Account name to start from
     * @param {number} [params.limit=100] - Up to 1000
     * @returns {Promise<object[]>} RC account records
     */
    async listRcAccounts({ start = '', limit = 100 } = {}) {
        try {
            const result = await this.proxy.client.call('rc_api', 'list_rc_accounts', {
                start, limit
            });
            return result?.rc_accounts || [];
        } catch (e) {
            console.warn('[ResourceCreditsAPI] list_rc_accounts failed:', e.message);
        }
        return [];
    }

    /**
     * List RC delegations directly made from/to an account
     * (rc_api.list_rc_direct_delegations).
     * Default order 'by_from_to' expects start = [from, to] tuple.
     * Pass {from, to} as the tuple's start to page through delegations
     * originating from `from` starting at delegatee `to`.
     * @param {object} [params]
     * @param {[string,string]} [params.start=['','']] - [from, to] tuple
     * @param {number} [params.limit=100] - Up to 1000
     * @returns {Promise<object[]>}
     */
    async listRcDirectDelegations({ start = ['', ''], limit = 100 } = {}) {
        try {
            // Normalize accounts in the start tuple if provided
            const normalizedStart = Array.isArray(start)
                ? [start[0] ? normalizeAccount(start[0]) : '', start[1] ? normalizeAccount(start[1]) : '']
                : start;
            const result = await this.proxy.client.call('rc_api', 'list_rc_direct_delegations', {
                start: normalizedStart,
                limit
            });
            return result?.rc_direct_delegations || [];
        } catch (e) {
            console.warn('[ResourceCreditsAPI] list_rc_direct_delegations failed:', e.message);
        }
        return [];
    }

    async getRCMana(account) {
        const normalizedAccount = normalizeAccount(account);
        // rc.getRCMana(username) — documented dpixa method
        return this.proxy.client.rc.getRCMana(normalizedAccount);
    }

    /**
     * Voting bar of an account, regenerated to now, with its downvote bar:
     * { current_mana, max_mana, percentage, regen_seconds, downvote }.
     *
     * dpixa's rc.getVPMana() refills a bar in 5 days whatever the chain says.
     * The refill time is a global property since hardfork 31 (6 days 16
     * hours), so the bars are computed here with the value the node reports
     * (see votingBars in utils/voteValue). dpixa's own figure is the fallback
     * when the account cannot be read.
     */
    async getVPMana(account) {
        const normalizedAccount = normalizeAccount(account);
        const client = this.proxy.client;
        try {
            const [accounts, snap] = await Promise.all([
                client.database.getAccounts([normalizedAccount]),
                getRewardSnapshot(this.proxy).catch(() => null),
            ]);
            const acc = Array.isArray(accounts) ? accounts[0] : null;
            if (acc && acc.voting_manabar) return votingBars(acc, snap);
        } catch (e) {
            console.warn('[ResourceCreditsAPI] voting bar from the account failed:', e.message);
        }
        // rc.getVPMana(username) — documented dpixa method
        return client.rc.getVPMana(normalizedAccount);
    }

    /**
     * Daily RC statistics report (rc_api.get_rc_stats, HF26+ nodes).
     *
     * The report carries, per resource type (history_bytes, new_accounts,
     * market_bytes, state_bytes, execution_time — in that index order):
     * `budget`, `pool` and `share` (basis points of the global RC regen
     * assigned to each pool), plus per-operation `ops.<name>.{count,avg_cost}`
     * observed over the previous day. Clients use `share` to reproduce the
     * chain's post-HF26 RC pricing; `null` on nodes without the method
     * (pre-HF26 forks price every pool against the full regen instead).
     *
     * @returns {Promise<object|null>}
     */
    async getRcStats() {
        try {
            const result = await this.proxy.client.call('rc_api', 'get_rc_stats', {});
            return result?.rc_stats || null;
        } catch (e) {
            console.warn('[ResourceCreditsAPI] get_rc_stats unavailable:', e.message);
        }
        return null;
    }

    /**
     * Calculate current RC mana from a raw RC account object.
     * Regenerates mana to current time.
     * @param {object} rcAccount - RC account object from findRcAccounts()
     * @returns {object} Manabar { current_mana, max_mana, percentage }
     */
    calculateRCMana(rcAccount) {
        // rc.calculateRCMana(rc_account) — documented dpixa method
        return this.proxy.client.rc.calculateRCMana(rcAccount);
    }

    /**
     * Calculate current voting power mana from a standard account object.
     * Regenerates mana to current time, with the refill time of the last
     * chain snapshot read (getRewardSnapshot); 5 days when none was read yet.
     * @param {object} account - Account object from getAccounts()
     * @param {object} [snap] - Chain snapshot; defaults to the cached one
     * @returns {object} Manabar { current_mana, max_mana, percentage, regen_seconds, downvote }
     */
    calculateVPMana(account, snap) {
        if (account && account.voting_manabar) {
            return votingBars(account, snap || getRewardSnapshotSync(this.proxy));
        }
        // rc.calculateVPMana(account) — documented dpixa method
        return this.proxy.client.rc.calculateVPMana(account);
    }

    /**
     * Estimate RC cost for an operation
     * @param {string} operationType - e.g., 'vote', 'comment', 'transfer'
     * @param {object} operationData - Operation parameters
     */
    async calculateRCCost(operationType, operationData = {}) {
        // This is a simplified estimation - actual cost depends on current RC pool state
        const baseCosts = {
            vote: 20000000,
            comment: 150000000,
            transfer: 10000000,
            custom_json: 5000000,
            claim_reward_balance: 5000000,
            delegate_vesting_shares: 10000000,
            transfer_to_vesting: 10000000,
            withdraw_vesting: 10000000
        };

        const baseCost = baseCosts[operationType] || 50000000;

        // Adjust for content size if applicable
        if (operationType === 'comment' && operationData.body) {
            const bodySize = operationData.body.length;
            return baseCost + (bodySize * 10000);
        }

        if (operationType === 'custom_json' && operationData.json) {
            const jsonSize = typeof operationData.json === 'string'
                ? operationData.json.length
                : JSON.stringify(operationData.json).length;
            return baseCost + (jsonSize * 5000);
        }

        return baseCost;
    }
}

// ============================================
// Communities API Group
// ============================================

/**
 * ISO 639-1 codes hivemind accepts for a community `lang`
 * (hive/indexer/community.py, LANGS). Anything else fails
 * `read_key_str(props, 'lang', 2, 'lang')` and the WHOLE updateProps op is
 * discarded by the indexer.
 */
const COMMUNITY_LANGS = new Set((
    'ab,aa,af,ak,sq,am,ar,an,hy,as,av,ae,ay,az,bm,ba,eu,be,bn,bh,bi,' +
    'bs,br,bg,my,ca,ch,ce,ny,zh,cv,kw,co,cr,hr,cs,da,dv,nl,dz,en,eo,' +
    'et,ee,fo,fj,fi,fr,ff,gl,ka,de,el,gn,gu,ht,ha,he,hz,hi,ho,hu,ia,' +
    'id,ie,ga,ig,ik,io,is,it,iu,ja,jv,kl,kn,kr,ks,kk,km,ki,rw,ky,kv,' +
    'kg,ko,ku,kj,la,lb,lg,li,ln,lo,lt,lu,lv,gv,mk,mg,ms,ml,mt,mi,mr,' +
    'mh,mn,na,nv,nd,ne,ng,nb,nn,no,ii,nr,oc,oj,cu,om,or,os,pa,pi,fa,' +
    'pl,ps,pt,qu,rm,rn,ro,ru,sa,sc,sd,se,sm,sg,sr,gd,sn,si,sk,sl,so,' +
    'st,es,su,sw,ss,sv,ta,te,tg,th,ti,bo,tk,tl,tn,to,tr,ts,tt,tw,ty,' +
    'ug,uk,ur,uz,ve,vi,vo,wa,cy,wo,fy,xh,yi,yo,za'
).split(','));

/**
 * What the hivemind indexer will accept in an `updateProps` payload —
 * transcribed from `CommunityOp._read_props` in hive/indexer/community.py
 * (identical in the steemit and openhive-network trees; pixamind is a
 * fork of one of them — IF THE FORK CHANGED `_read_props`, CHANGE IT HERE,
 * this is the only place the client encodes those rules).
 *
 * The indexer validates with `assert`; the first failure aborts validation,
 * the op is skipped, and the only trace is an `error` notification written
 * to the actor (see getLastPropsRejection). hived has already included the
 * tx, so from the client's side the broadcast "succeeded" and the edit just
 * never appears — the classic "sometimes it works" symptom, because whether
 * it works depends on the CONTENT:
 *   - every string must equal its own strip(): a trailing space in the
 *     title, or an Enter at the end of the description textarea, fails
 *     'invalid padding';
 *   - title 3–20 code points, not starting with '@' or '#';
 *   - about ≤ 120, description ≤ 1000, flag_text ≤ 1000 (blank allowed);
 *   - lang must be one of COMMUNITY_LANGS (exactly two lowercase letters);
 *   - is_nsfw must be a JSON boolean;
 *   - any key outside validKeys fails 'extraneous keys' — the op is dropped
 *     with all of its valid fields;
 *   - an empty props object fails 'props were blank'.
 */
const COMMUNITY_PROPS_RULES = Object.freeze({
    validKeys:   Object.freeze(['title', 'about', 'lang', 'is_nsfw', 'description', 'flag_text', 'settings']),
    title:       Object.freeze({ min: 3, max: 20, badPrefix: Object.freeze(['@', '#']) }),
    about:       Object.freeze({ max: 120 }),
    description: Object.freeze({ max: 1000 }),
    flag_text:   Object.freeze({ max: 1000 }),
    langs:       COMMUNITY_LANGS,
});

class CommunitiesAPI {
    constructor(proxy) { this.proxy = proxy; }

    /** The indexer's updateProps rules — see COMMUNITY_PROPS_RULES. */
    get PROPS_RULES() { return COMMUNITY_PROPS_RULES; }

    /**
     * Shape an updateProps payload the way the indexer will validate it, and
     * report what would still make it discard the op.
     *
     * Trims every string (the indexer's padding rule), lowercases `lang`,
     * coerces `is_nsfw` to a boolean, and REMOVES keys the indexer does not
     * know — one unknown key would otherwise take the whole op down. Then it
     * checks the length / prefix / language rules and lists every violation
     * instead of stopping at the first, so a form can show them all.
     *
     * @param {object} props - what the form wants to send
     * @param {object} [rules=COMMUNITY_PROPS_RULES]
     * @returns {{ props: object, problems: Array<{key: string, reason: string}>, dropped: string[] }}
     *   `props`    — normalized payload; broadcast THIS, and pass THIS to
     *                awaitPropsVisible so the read-back compares like with like
     *   `problems` — non-empty means the indexer would reject the op: do not
     *                broadcast, show them to the user
     *   `dropped`  — unknown keys that were removed (warn, the data is lost)
     */
    static normalizeProps(props, rules = COMMUNITY_PROPS_RULES) {
        const out = {};
        const problems = [];
        const dropped = [];
        if (!props || typeof props !== 'object' || Array.isArray(props)) {
            return { props: out, problems: [{ key: 'props', reason: 'props must be an object' }], dropped };
        }

        const cp = (s) => Array.from(s).length;   // code points, like Python len()

        for (const key of Object.keys(props)) {
            if (props[key] === undefined) continue;
            if (!rules.validKeys.includes(key)) { dropped.push(key); continue; }

            if (key === 'is_nsfw') {
                out.is_nsfw = !!props.is_nsfw;
                continue;
            }
            if (key === 'settings') {
                const s = props.settings;
                if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).length === 0) {
                    problems.push({ key, reason: 'settings must be a non-empty object' });
                } else {
                    out.settings = s;
                }
                continue;
            }

            let v = props[key] == null ? '' : String(props[key]).trim();
            if (key === 'lang') v = v.toLowerCase();
            out[key] = v;
        }

        if (out.title !== undefined) {
            const n = cp(out.title);
            if (n < rules.title.min) problems.push({ key: 'title', reason: `title must be at least ${rules.title.min} characters` });
            else if (n > rules.title.max) problems.push({ key: 'title', reason: `title must be at most ${rules.title.max} characters (${n} given)` });
            else if (rules.title.badPrefix.includes(out.title[0])) problems.push({ key: 'title', reason: 'title cannot start with @ or #' });
        }
        for (const key of ['about', 'description', 'flag_text']) {
            if (out[key] !== undefined && cp(out[key]) > rules[key].max) {
                problems.push({ key, reason: `${key} must be at most ${rules[key].max} characters (${cp(out[key])} given)` });
            }
        }
        if (out.lang !== undefined && !rules.langs.has(out.lang)) {
            problems.push({ key: 'lang', reason: `lang "${out.lang}" is not a two-letter ISO 639-1 code the indexer accepts` });
        }
        if (Object.keys(out).length === 0) {
            problems.push({ key: 'props', reason: 'nothing to update' });
        }

        return { props: out, problems, dropped };
    }

    /** Instance form of the static helper, for callers that only hold `api`. */
    normalizeProps(props) { return CommunitiesAPI.normalizeProps(props, this.PROPS_RULES); }

    /**
     * Why did the indexer skip the last community op this account signed?
     *
     * When `CommunityOp.validate` fails, hivemind writes an `error`
     * notification to the ACTOR (the account in required_posting_auths —
     * for a portal editing itself, the portal) whose message carries the
     * failed assertion, e.g. "error: exceeds max len: title" or
     * "error: invalid padding: description". bridge.account_notifications
     * is the only place that reason is visible. Best-effort: the row lands
     * only once hivemind has processed the block, and a node may not expose
     * min_score; returns null when nothing recent is found.
     *
     * @param {string} actor - the account that signed the custom_json
     * @param {object} [options]
     * @param {number} [options.sinceTs]         - epoch ms; ignore errors dated before this
     *   (pass the time you broadcast, minus a minute of clock skew — an error
     *   left over from an earlier attempt is not the answer to this one)
     * @param {number} [options.sinceMs=300000] - used when sinceTs is absent
     * @param {number} [options.limit=20]
     * @returns {Promise<{reason: string, date: string}|null>}
     */
    async getLastPropsRejection(actor, options = {}) {
        const { sinceTs = null, sinceMs = 5 * 60 * 1000, limit = 20 } = options;
        const normalizedActor = normalizeAccount(actor);
        if (!normalizedActor || !this.proxy.client?.pixamind?.getAccountNotifications) return null;

        let rows = null;
        try {
            rows = await this.proxy.client.pixamind.getAccountNotifications({ account: normalizedActor, limit, min_score: 0 });
        } catch (_) {
            try {
                rows = await this.proxy.client.pixamind.getAccountNotifications({ account: normalizedActor, limit });
            } catch (e) {
                console.warn('[CommunitiesAPI] getLastPropsRejection read failed:', e.message);
                return null;
            }
        }
        if (!Array.isArray(rows)) return null;

        const cutoff = Number.isFinite(sinceTs) ? sinceTs : Date.now() - sinceMs;
        for (const row of rows) {
            if (!row || row.type !== 'error') continue;
            const date = typeof row.date === 'string' ? row.date : '';
            const ts = date ? Date.parse(date.endsWith('Z') ? date : date + 'Z') : NaN;
            if (Number.isFinite(ts) && ts < cutoff) continue;
            const msg = typeof row.msg === 'string' ? row.msg : '';
            return { reason: msg.replace(/^error:\s*/i, '') || 'rejected by the indexer', date };
        }
        return null;
    }

    /**
     * Resolve the active user for write operations. The synchronous
     * `currentAccount` getter and the async `getActiveAccount()` both back
     * onto the same field today, but the rest of the codebase already uses a
     * synchronous-first / async-fallback pattern (see proxy.unlockWithPin),
     * so do the same here. Returns null if no session is active.
     * @returns {Promise<string|null>}
     */
    async _getActiveUser() {
        const sm = this.proxy.sessionManager;
        if (!sm) return null;
        return sm.currentAccount || (await sm.getActiveAccount?.()) || null;
    }

    /**
     * Sanitize a bridge community object field by field.
     *
     * getCommunity and listCommunities were handing the caller raw chain data,
     * so a community's avatar and its title/about text reached the UI without
     * passing any validator — the one entity type that had no sanitizer at all.
     * A community is owned by whoever created it, so every field here is
     * attacker-controlled in exactly the way an account profile is.
     *
     * @param {object} raw — bridge.get_community payload
     * @returns {object|null}
     */
    _sanitizeCommunity(raw) {
        if (!raw || typeof raw !== 'object') return null;

        const cs = this.proxy.contentSanitizer;
        if (!cs) return null;

        const safeMetaStr = cs.safeJson(JSON.stringify(raw.settings || {}));
        let settings = {};
        try { settings = JSON.parse(safeMetaStr); } catch (e) {}

        return {
            _entity_type: 'community',
            _sanitized:   true,
            _stored_at:   Date.now(),

            // Identity — community names are hive-NNNNN, not usernames, so they
            // go through safeString rather than sanitizeUsername.
            name:  cs.safeString(raw.name || '', 64) || '',
            title: cs.safeString(raw.title || '', 256) || '',
            about: cs.safeString(raw.about || '', 512) || '',
            lang:  cs.safeString(raw.lang || '', 8) || '',

            // The image. Same gate as an account avatar.
            avatar_url: cs.safeProfileImage(raw.avatar_url),

            // Long-form text — rendered at the description tier, not raw.
            description: raw.description ? cs.renderDescription(String(raw.description)) : '',
            // v4.5.2: the same text as plain (HTML-stripped) source, for edit
            // forms. Pre-filling a textarea with the RENDERED html and saving
            // it back re-broadcasts markup as the description: it grows on
            // every round trip, blows the indexer's 1000-char cap, and the
            // renderer's trailing newline trips its padding rule — another
            // way an edit is included on chain and never applied.
            description_source: cs.safeString(String(raw.description || ''), 4000) || '',
            flag_text:   cs.safeString(raw.flag_text || '', 1000) || '',

            // Counters
            type_id:      VALIDATORS.safe_number(raw.type_id) ?? 0,
            subscribers:  VALIDATORS.safe_number(raw.subscribers) ?? 0,
            num_pending:  VALIDATORS.safe_number(raw.num_pending) ?? 0,
            num_authors:  VALIDATORS.safe_number(raw.num_authors) ?? 0,
            sum_pending:  VALIDATORS.safe_number(raw.sum_pending) ?? 0,
            is_nsfw:      VALIDATORS.safe_bool(raw.is_nsfw) ?? false,
            created_at:   VALIDATORS.safe_timestamp(raw.created_at),

            // Rosters — usernames only, anything unparseable dropped
            admins: Array.isArray(raw.admins)
                ? raw.admins.map(a => cs.sanitizeUsername(a)).filter(Boolean).slice(0, 50)
                : [],
            team: Array.isArray(raw.team)
                ? raw.team.map(entry => Array.isArray(entry)
                    ? [cs.sanitizeUsername(entry[0]), cs.safeString(entry[1] || '', 32) || '']
                    : null).filter(e => e && e[0]).slice(0, 100)
                : [],

            settings,
            context: (raw.context && typeof raw.context === 'object')
                ? {
                    role:        cs.safeString(raw.context.role || '', 32) || '',
                    subscribed:  VALIDATORS.safe_bool(raw.context.subscribed) ?? false,
                    title:       cs.safeString(raw.context.title || '', 128) || '',
                }
                : null,
        };
    }

    /**
     * bridge.get_community, unsanitized. INTERNAL ONLY — every public path
     * runs the result through _sanitizeCommunity before it leaves this class.
     * @private
     */
    async _fetchRawCommunity(name, observer = '') {
        const params = { name };
        if (observer) params.observer = observer;
        return this.proxy.client.pixamind.getCommunity(params);
    }

    async getCommunity(name, observer = '') {
        // bridge.get_community — canonical bridge API
        try {
            const raw = await this._fetchRawCommunity(name, observer);
            return this._sanitizeCommunity(raw);
        } catch (e) {
            console.warn('[CommunitiesAPI] getCommunity failed:', e.message);
        }
        return null;
    }

    /**
     * The subset of updateProps fields this class can verify by reading the
     * community back, coerced to the shape hivemind stores them in.
     * `settings` is deliberately excluded: hivemind merges it rather than
     * replacing it, so the broadcast value is not what the row will hold.
     * @private
     */
    static _comparableProps(props) {
        const out = {};
        if (!props || typeof props !== 'object') return out;
        for (const k of ['title', 'about', 'lang', 'description', 'flag_text']) {
            if (props[k] !== undefined) out[k] = props[k] == null ? '' : String(props[k]);
        }
        if (props.is_nsfw !== undefined) out.is_nsfw = !!props.is_nsfw;
        return out;
    }

    /** @private */
    static _propsMatch(raw, expected) {
        if (!raw || typeof raw !== 'object') return false;
        for (const [k, v] of Object.entries(expected)) {
            if (k === 'is_nsfw') {
                if (!!raw.is_nsfw !== v) return false;
            } else if (String(raw[k] ?? '') !== v) {
                return false;
            }
        }
        return true;
    }

    /**
     * Wait until hivemind reports the community with the props that were
     * broadcast.
     *
     * An `updateProps` custom_json is inclusion-confirmed by hived, but hived
     * never interprets it: hivemind parses the op when it processes that
     * block, a second or two later (longer on a small or distant node), and
     * bridge.get_community is answered by hivemind. A single read right after
     * the broadcast resolves can therefore still return the previous title,
     * about or description — the exact symptom of "my edit does not show".
     * This is the community-side twin of VotesAPI#awaitVoteVisible: it polls
     * the raw bridge row until every comparable field in `props` matches,
     * or gives up.
     *
     * The comparison is against the RAW row, before sanitization, because the
     * caller's props are raw too and hivemind stores them verbatim; comparing
     * sanitized output would never match on `description` (rendered to HTML).
     * The community handed back is sanitized like every other public result.
     *
     * How long this takes is NOT "a second or two". hivemind's live sync
     * trails hived's head by `trail_blocks` (default 2) for fork safety, so
     * the block that holds the tx is processed only once two more blocks
     * exist — six seconds on a three-second chain — plus its own polling
     * cadence and, in front of it, jussi's response cache (3 s per
     * bridge.* key in the stock config). Budget for 8–12 s in the normal
     * case, hence the 20 s default; `visible: false` before that is almost
     * always a rejected payload, not a slow indexer (see
     * getLastPropsRejection and normalizeProps).
     *
     * Pass `props` exactly as broadcast — ideally the `props` returned by
     * normalizeProps — so the comparison is like with like.
     *
     * `options.observer` should be the same account the page will query
     * with: jussi keys its cache on the full params, so polling with the
     * page's params is what leaves a FRESH row in the cache entry the page
     * is about to hit; polling with different params can succeed while the
     * page still gets a stale cached copy for the rest of the TTL.
     *
     * When `options.blockNum` (the `block_num` a synchronous broadcast
     * returned) is given, hivemind's head block is polled first so the
     * heavier bridge reads only start once the block is indexed; that gate
     * falls through immediately when hive.db_head_state is not routed on the
     * node (see TransactionStatusAPI#getHivemindHead), so the read-back below
     * remains the ground truth either way. Both phases share one budget.
     *
     * @param {string} name - community account (e.g. "hive-123456")
     * @param {object} props - the props object that was broadcast
     * @param {object} [options]
     * @param {number} [options.tries=20]        - total budget in reads (× intervalMs)
     * @param {number} [options.intervalMs=1000] - delay between reads
     * @param {number} [options.blockNum]        - block containing the tx, if known
     * @param {string} [options.observer]        - the observer the page will use
     * @returns {Promise<{visible: boolean, community: (object|null), tries: number}>}
     *   `visible` false means hivemind had not applied the props within the
     *   budget — NOT that the broadcast failed; the tx is in the block the
     *   broadcast reported. (It is also what a props object hivemind's own
     *   validation rejected looks like: on chain, never applied.) `community`
     *   is the last sanitized row read, or null if every read failed.
     */
    async awaitPropsVisible(name, props, options = {}) {
        const expected = CommunitiesAPI._comparableProps(props);
        return this._awaitCommunityMatch(
            name,
            raw => CommunitiesAPI._propsMatch(raw, expected),
            options,
            'awaitPropsVisible'
        );
    }

    /**
     * Wait until hivemind reports `account` holding `role` in the community
     * — and, implicitly, until hivemind knows the community exists at all.
     *
     * Needed right after a portal is created: the account_create and the
     * first `setRole` are inclusion-confirmed by hived, but a follow-up
     * `updateProps` sent before hivemind has registered the community is
     * dropped silently (on chain, never applied). Polling the roster replaces
     * a fixed sleep with the actual condition the next op depends on.
     *
     * `role` is matched against the raw `team` roster (`[account, role, …]`
     * rows); 'admin' is also satisfied by the raw `admins` list.
     *
     * @param {string} name - community account (e.g. "hive-123456")
     * @param {string} account
     * @param {string} role - 'owner' | 'admin' | 'mod' | 'member' | 'guest' | 'muted'
     * @param {object} [options] - same as awaitPropsVisible
     * @returns {Promise<{visible: boolean, community: (object|null), tries: number}>}
     */
    async awaitRoleVisible(name, account, role, options = {}) {
        const normalizedAccount = normalizeAccount(account);
        const wantRole = String(role || '').toLowerCase();
        return this._awaitCommunityMatch(
            name,
            raw => {
                const inTeam = Array.isArray(raw.team) && raw.team.some(entry =>
                    Array.isArray(entry) && entry[0] === normalizedAccount
                    && String(entry[1] || '').toLowerCase() === wantRole);
                const inAdmins = wantRole === 'admin' && Array.isArray(raw.admins)
                    && raw.admins.includes(normalizedAccount);
                return inTeam || inAdmins;
            },
            options,
            'awaitRoleVisible'
        );
    }

    /**
     * Shared read-back loop behind awaitPropsVisible / awaitRoleVisible.
     * `matches` is evaluated on the RAW bridge row; the community returned
     * is sanitized. See awaitPropsVisible for the timing rationale and the
     * blockNum gate.
     * @private
     */
    async _awaitCommunityMatch(name, matches, options = {}, label = 'awaitCommunityMatch') {
        const { tries = 20, intervalMs = 1000, blockNum = null, observer = '' } = options;

        // One budget for both phases. The head-block gate is cheap and lets
        // the bridge polling start only once the block is indexed, but it
        // must not add its own budget on top: a stalled indexer would then
        // hold the UI for twice as long.
        const deadline = Date.now() + tries * intervalMs;
        const gateTries = Math.max(1, Math.ceil(tries / 2));

        if (Number.isInteger(blockNum) && blockNum > 0
            && this.proxy.transaction && typeof this.proxy.transaction.awaitHivemindBlock === 'function') {
            try {
                await this.proxy.transaction.awaitHivemindBlock(blockNum, { tries: gateTries, intervalMs });
            } catch (e) {
                console.warn(`[CommunitiesAPI] ${label} head-block gate failed:`, e.message);
            }
        }

        // Always at least a few real reads, even if the gate used the budget.
        const minReads = Math.min(3, tries);
        let community = null;
        let attempt = 0;
        for (;;) {
            let raw = null;
            try {
                raw = await this._fetchRawCommunity(name, observer);
            } catch (e) {
                console.warn(`[CommunitiesAPI] ${label} read failed:`, e.message);
            }
            attempt++;

            if (raw && typeof raw === 'object') {
                community = this._sanitizeCommunity(raw);
                let hit = false;
                try { hit = !!matches(raw); } catch (_) { hit = false; }
                if (hit) {
                    return { visible: true, community, tries: attempt };
                }
            }

            if (attempt >= tries || (attempt >= minReads && Date.now() >= deadline)) break;
            await new Promise(resolve => setTimeout(resolve, intervalMs));
        }
        return { visible: false, community, tries: attempt };
    }

    async listCommunities(options = {}) {
        // bridge.list_communities — canonical bridge API
        // Params: last (string, paging), limit (int, default 100),
        //         query (string, filters title/about), sort (rank|new|subs),
        //         observer (string, valid account)
        try {
            const params = {};
            if (options.last)     params.last     = options.last;
            if (options.limit)    params.limit    = options.limit;
            if (options.query)    params.query    = options.query;
            if (options.sort)     params.sort     = options.sort;
            if (options.observer) params.observer = options.observer;
            const list = await this.proxy.client.pixamind.listCommunities(params);
            return Array.isArray(list)
                ? list.map(c => this._sanitizeCommunity(c)).filter(Boolean)
                : [];
        } catch (e) {
            console.warn('[CommunitiesAPI] listCommunities failed:', e.message);
        }
        return [];
    }

    async getSubscriptions(account) {
        const normalizedAccount = normalizeAccount(account);

        // pixamind.listAllSubscriptions({account}) — documented dpixa method
        try {
            return await this.proxy.client.pixamind.listAllSubscriptions({ account: normalizedAccount });
        } catch (e) {
            console.warn('[CommunitiesAPI] getSubscriptions failed:', e.message);
        }
        return [];
    }

    async getRankedPosts(options = {}) {
        const sort = options.sort || 'trending';
        const validSorts = ['trending', 'created', 'hot', 'promoted', 'active', 'votes', 'children', 'cashout'];
        const dbSort = validSorts.includes(sort) ? sort : 'trending';

        const q = {
            tag: options.tag || '',
            limit: parseInt(options.limit, 10) || 20
        };
        if (options.start_author) q.start_author = options.start_author;
        if (options.start_permlink) q.start_permlink = options.start_permlink;

        // For sort='created', try condenser_api.get_discussions_by_created first.
        // On modern HAF nodes this is shimmed onto hivemind so freshness should
        // match bridge — but Pixa is a fork and may behave differently, so we
        // probe condenser first and fall back to bridge on any failure.
        // For ranked sorts (trending/hot/promoted/votes/active/cashout/children)
        // we go straight to bridge: those rankings are computed by hivemind SQL
        // and have no head-block alternative.
        let rawResults = null;

        if (dbSort === 'created') {
            try {
                const condenserQuery = { tag: q.tag || '', limit: q.limit };
                if (q.start_author) condenserQuery.start_author = q.start_author;
                if (q.start_permlink) condenserQuery.start_permlink = q.start_permlink;
                rawResults = await this.proxy.client.call(
                    'condenser_api',
                    'get_discussions_by_created',
                    [condenserQuery]
                );
            } catch (e) {
                console.warn(`[CommunitiesAPI] condenser_api.get_discussions_by_created failed, falling back to bridge:`, e.message);
                rawResults = null;
            }
        }

        if (!rawResults || !Array.isArray(rawResults) || rawResults.length === 0) {
            // bridge.get_ranked_posts via dpixa pixamind helper. Pagination
            // requires forwarding the start cursor — without it, every
            // subsequent page re-fetches posts 0-19 and the Feed's dedupe
            // step silently returns an empty array.
            try {
                const bridgeArgs = { sort: dbSort, tag: q.tag || '', limit: q.limit };
                if (q.start_author) bridgeArgs.start_author = q.start_author;
                if (q.start_permlink) bridgeArgs.start_permlink = q.start_permlink;
                rawResults = await this.proxy.client.pixamind.getRankedPosts(bridgeArgs);
            } catch (e) {
                console.warn(`[CommunitiesAPI] getRankedPosts(${dbSort}) failed:`, e.message);
                // v4.10.0: `options.strict`. A failed read answers [] like an
                // empty listing, which is fine for a caller that only lists.
                // One that SAYS a listing is empty ("nothing is promoted right
                // now") has to tell the two apart, and asks for the error.
                if (options.strict) {
                    throw new PixaAPIError(
                        `The ${dbSort} listing could not be read`, 'RANKED_POSTS_UNAVAILABLE',
                        { sort: dbSort, tag: q.tag, cause: e && e.message });
                }
            }
        }

        if (!rawResults || !Array.isArray(rawResults)) return [];

        if (!this.proxy.sanitizationPipeline) {
            console.error('[CommunitiesAPI] Sanitizer pipeline not available — refusing to serve raw content');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeContentList(rawResults, 'CommunitiesAPI');
    }

    /**
     * The promotion memos the node's indexer counts, the one to write first:
     * `features.promotion_memos` of pixamind_api.get_info, e.g.
     * ["/category/@author/permlink", "@author/permlink"].
     *
     * [] when the node does not say — Pixamind up to 1.0.0, which counts
     * "@author/permlink" only and has no such field; a node that does not
     * index promotions; a node without Pixamind — and when it cannot be
     * asked. Never rejects: on [] BroadcastAPI#promotionMemo writes the short
     * memo, which every Pixamind counts.
     *
     * An answer serves for PROMOTION_MEMOS_TTL_MS and calls made while one is
     * on its way share it; a read that failed is not kept.
     *
     * @returns {Promise<string[]>}
     */
    getPromotionMemos() {
        const kept = this._promotionMemos;
        if (kept && Date.now() - kept.at < PROMOTION_MEMOS_TTL_MS) return Promise.resolve(kept.forms.slice());
        if (this._promotionMemosRead) return this._promotionMemosRead.then((forms) => forms.slice());

        const read = Promise.resolve()
            .then(() => this.proxy.client.call('pixamind_api', 'get_info', {}))
            .then((info) => {
                const listed = info && info.features ? info.features.promotion_memos : null;
                const forms = Array.isArray(listed)
                    ? listed.filter((form) => typeof form === 'string' && form.length > 0 && form.length <= 64).slice(0, 8)
                    : [];
                this._promotionMemos = { at: Date.now(), forms };
                return forms;
            }, (e) => {
                console.warn('[CommunitiesAPI] pixamind_api.get_info failed:', e && e.message);
                return [];
            });
        this._promotionMemosRead = read;
        const settle = () => { if (this._promotionMemosRead === read) this._promotionMemosRead = null; };
        read.then(settle, settle);
        return read.then((forms) => forms.slice());
    }

    async getAccountPosts(account, sort = 'blog', options = {}) {
        const normalizedAccount = normalizeAccount(account);

        const validSorts = ['blog', 'feed', 'comments', 'trending', 'created', 'hot', 'promoted', 'active', 'votes', 'children', 'cashout'];
        const dbSort = validSorts.includes(sort) ? sort : 'blog';

        // get_discussions_by_comments uses start_author; blog/feed/others use tag
        const q = { limit: parseInt(options.limit, 10) || 20 };
        if (dbSort === 'comments') {
            q.start_author = normalizedAccount;
            if (options.start_permlink) q.start_permlink = options.start_permlink;
        } else {
            q.tag = normalizedAccount;
            if (options.start_author) q.start_author = options.start_author;
            if (options.start_permlink) q.start_permlink = options.start_permlink;
        }

        // condenser_api.get_discussions_by_${sort} — direct call.
        // Replaces dpixa's database.getDiscussions(sort, q) wrapper, which
        // makes the same wire request but obscures the underlying API.
        // For sort='blog'/'feed', q.tag is the account name (legacy quirk
        // of condenser_api). For sort='comments', the cursor uses
        // start_author/start_permlink directly (q has no tag field).
        // NOTE: on modern HAF nodes most of these methods are themselves
        // shimmed onto hivemind, so freshness will match bridge for those
        // sorts. Pixa is a fork — behaviour may differ; we keep the
        // explicit condenser path so it's easy to compare.
        let rawResults = null;

        try {
            rawResults = await this.proxy.client.call(
                'condenser_api',
                `get_discussions_by_${dbSort}`,
                [q]
            );
        } catch (e) {
            console.warn(`[CommunitiesAPI] condenser_api.get_discussions_by_${dbSort} failed:`, e.message);
        }

        if (!rawResults || !Array.isArray(rawResults)) return [];

        if (!this.proxy.sanitizationPipeline) {
            console.error('[CommunitiesAPI] Sanitizer pipeline not available — refusing to serve raw content');
            return [];
        }

        return this.proxy.sanitizationPipeline.sanitizeContentList(rawResults, 'CommunitiesAPI');
    }

    // ========================================================================
    // Bridge API — Additional Methods (v4.1.0)
    // ========================================================================

    /**
     * Get a full discussion thread (post + all nested comments)
     * @param {string} author - Post author
     * @param {string} permlink - Post permlink
     * @param {string} [observer=''] - Observer account for personalization
     * @returns {Promise<object>} Full discussion tree
     */
    async getDiscussion(author, permlink, observer = '') {
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor) return null;

        try {
            return await this.proxy.client.call('bridge', 'get_discussion', {
                author: normalizedAuthor,
                permlink,
                observer
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_discussion failed:', e.message);
        }
        return null;
    }

    /**
     * Get a single post via Bridge (richer format than condenser_api.get_content)
     * @param {string} author - Post author
     * @param {string} permlink - Post permlink
     * @param {string} [observer=''] - Observer account
     * @returns {Promise<object|null>}
     */
    async getPost(author, permlink, observer = '') {
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor) return null;

        try {
            return await this.proxy.client.call('bridge', 'get_post', {
                author: normalizedAuthor,
                permlink,
                observer
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_post failed:', e.message);
        }
        return null;
    }

    /**
     * Get lightweight post header (no body or votes)
     * @param {string} author
     * @param {string} permlink
     * @returns {Promise<object|null>}
     */
    async getPostHeader(author, permlink) {
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor) return null;

        try {
            return await this.proxy.client.call('bridge', 'get_post_header', {
                author: normalizedAuthor,
                permlink
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_post_header failed:', e.message);
        }
        return null;
    }

    /**
     * Get profile data via Bridge (includes computed reputation, follower counts)
     * @param {string} account
     * @param {string} [observer=''] - Observer account
     * @returns {Promise<object|null>}
     */
    async getProfile(account, observer = '') {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return null;

        try {
            return await this.proxy.client.call('bridge', 'get_profile', {
                account: normalizedAccount,
                observer
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_profile failed:', e.message);
        }
        return null;
    }

    /**
     * Get user's context within a community (role, title, subscription status)
     * @param {string} name - Community name (e.g. "hive-123456")
     * @param {string} account - Account to check
     * @returns {Promise<object|null>} { role, title, subscribed }
     */
    async getCommunityContext(name, account) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return null;

        try {
            return await this.proxy.client.call('bridge', 'get_community_context', {
                name,
                account: normalizedAccount
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_community_context failed:', e.message);
        }
        return null;
    }

    /**
     * Get the follow/mute relationship between two accounts
     * @param {string} account1
     * @param {string} account2
     * @returns {Promise<object|null>} { follows, ignores, blacklists, follow_blacklists }
     */
    async getRelationshipBetweenAccounts(account1, account2) {
        const normalized1 = normalizeAccount(account1);
        const normalized2 = normalizeAccount(account2);
        if (!normalized1 || !normalized2) return null;

        try {
            return await this.proxy.client.call('bridge', 'get_relationship_between_accounts', [normalized1, normalized2]);
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_relationship_between_accounts failed:', e.message);
        }
        return null;
    }

    /**
     * Get follow list (blacklist/mute list) for an account
     * @param {string} account
     * @returns {Promise<object|null>}
     */
    async getFollowList(account) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return null;

        try {
            return await this.proxy.client.call('bridge', 'get_follow_list', {
                account: normalizedAccount
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_follow_list failed:', e.message);
        }
        return null;
    }

    /**
     * Check if a user follows any blacklists/mute lists
     * @param {string} account
     * @returns {Promise<boolean>}
     */
    async doesUserFollowAnyLists(account) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return false;

        try {
            return await this.proxy.client.call('bridge', 'does_user_follow_any_lists', {
                account: normalizedAccount
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.does_user_follow_any_lists failed:', e.message);
        }
        return false;
    }

    /**
     * Get payout statistics for a community
     * @param {string} name - Community name
     * @returns {Promise<object|null>}
     */
    async getPayoutStats(name) {
        try {
            return await this.proxy.client.call('bridge', 'get_payout_stats', { community: name });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.get_payout_stats failed:', e.message);
        }
        return null;
    }

    /**
     * List roles assigned within a community
     * @param {string} name - Community name
     * @param {string} [last=''] - Last account for pagination
     * @param {number} [limit=100]
     * @returns {Promise<object[]>} Array of [account, role, title]
     */
    async listCommunityRoles(name, last = '', limit = 100) {
        try {
            return await this.proxy.client.call('bridge', 'list_community_roles', {
                community: name,
                last,
                limit
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.list_community_roles failed:', e.message);
        }
        return [];
    }

    /**
     * List subscribers to a community
     * @param {string} name - Community name
     * @param {string} [last=''] - Last account for pagination
     * @param {number} [limit=100]
     * @returns {Promise<object[]>} Array of [account, role, title, created]
     */
    async listSubscribers(name, last = '', limit = 100) {
        try {
            return await this.proxy.client.call('bridge', 'list_subscribers', {
                community: name,
                last,
                limit
            });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.list_subscribers failed:', e.message);
        }
        return [];
    }

    /**
     * List popular communities (alternative ranking)
     * @param {number} [limit=25]
     * @returns {Promise<object[]>}
     */
    async listPopCommunities(limit = 25) {
        try {
            return await this.proxy.client.call('bridge', 'list_pop_communities', { limit });
        } catch (e) {
            console.warn('[CommunitiesAPI] bridge.list_pop_communities failed:', e.message);
        }
        return [];
    }

    /**
     * List popular communities with full filtering/sorting/paging
     * bridge.list_pop_communities with extended options
     * @param {object} [options]
     * @param {string} [options.last] - community name for paging
     * @param {number} [options.limit] - max results
     * @param {string} [options.query] - filter against title/about
     * @param {string} [options.sort] - rank|new|subs
     * @param {string} [options.observer] - valid account
     * @returns {Promise<object[]>}
     */
    async listPopularCommunities(options = {}) {
        try {
            const params = {};
            if (options.last)     params.last     = options.last;
            if (options.limit)    params.limit    = options.limit;
            if (options.query)    params.query    = options.query;
            if (options.sort)     params.sort     = options.sort;
            if (options.observer) params.observer = options.observer;
            const res = await this.proxy.client.call('bridge.list_pop_communities', params);
            console.log(res);
            return res;
        } catch (e) {
            console.warn('[CommunitiesAPI] listPopularCommunities failed:', e.message);
        }
        return [];
    }

    // ========================================================================
    // Community Broadcast Convenience Methods (custom_json wrappers) (v4.1.0)
    // ========================================================================

    /**
     * Set a role for an account within a community
     * @param {string} community - Community name (e.g. "hive-123456")
     * @param {string} account - Account to assign role to
     * @param {string} role - Role: 'admin', 'mod', 'member', 'guest', 'muted'
     * @returns {Promise<object>} TransactionConfirmation
     */
    async setRole(community, account, role) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        // Requires the authority of whoever is setting the role
        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['setRole', { community, account: normalizedAccount, role }])
        });
    }

    /**
     * Set a title/badge for an account within a community (Mods or higher)
     * @param {string} community
     * @param {string} account
     * @param {string} title - Badge/title text
     * @returns {Promise<object>}
     */
    async setUserTitle(community, account, title) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['setUserTitle', { community, account: normalizedAccount, title }])
        });
    }

    /**
     * Mute a post within a community (Mods or higher)
     * @param {string} community
     * @param {string} account - Author of the post
     * @param {string} permlink
     * @param {string} notes - Reason for muting (use 'spam' for spam)
     * @returns {Promise<object>}
     */
    async mutePost(community, account, permlink, notes = '') {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['mutePost', { community, account: normalizedAccount, permlink, notes }])
        });
    }

    /**
     * Unmute a post within a community (Mods or higher)
     * @param {string} community
     * @param {string} account
     * @param {string} permlink
     * @param {string} notes
     * @returns {Promise<object>}
     */
    async unmutePost(community, account, permlink, notes = '') {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['unmutePost', { community, account: normalizedAccount, permlink, notes }])
        });
    }

    /**
     * Update community properties (Admin only)
     *
     * Resolves when the tx is in a block; hivemind applies the props a second
     * or two later. Read the community back with awaitPropsVisible(community,
     * props, { blockNum: result.block_num }) before re-rendering from bridge.
     *
     * @param {string} community
     * @param {object} props - { title, about, lang, is_nsfw, description, flag_text }
     * @returns {Promise<object>}
     */
    async updateCommunityProps(community, props) {
        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['updateProps', { community, props }])
        });
    }

    /**
     * Subscribe to a community
     * @param {string} community
     * @returns {Promise<object>}
     */
    async subscribe(community) {
        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['subscribe', { community }])
        });
    }

    /**
     * Unsubscribe from a community
     * @param {string} community
     * @returns {Promise<object>}
     */
    async unsubscribe(community) {
        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['unsubscribe', { community }])
        });
    }

    /**
     * Pin a post to the top of the community homepage (Mods or higher)
     * @param {string} community
     * @param {string} account - Post author
     * @param {string} permlink
     * @returns {Promise<object>}
     */
    async pinPost(community, account, permlink) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['pinPost', { community, account: normalizedAccount, permlink }])
        });
    }

    /**
     * Unpin a post from the community homepage (Mods or higher)
     * @param {string} community
     * @param {string} account
     * @param {string} permlink
     * @returns {Promise<object>}
     */
    async unpinPost(community, account, permlink) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['unpinPost', { community, account: normalizedAccount, permlink }])
        });
    }

    /**
     * Flag a post for community review (any user)
     * @param {string} community
     * @param {string} account - Post author
     * @param {string} permlink
     * @param {string} notes - Reason for flagging
     * @returns {Promise<object>}
     */
    async flagPost(community, account, permlink, notes = '') {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT');

        const activeUser = await this._getActiveUser();
        if (!activeUser) throw new PixaAPIError('No active session', 'NO_SESSION');

        return this.proxy.broadcast.customJson({
            requiredAuths: [],
            requiredPostingAuths: [activeUser],
            id: 'community',
            json: JSON.stringify(['flagPost', { community, account: normalizedAccount, permlink, notes }])
        });
    }
}

// ============================================
// Account By Key API Group
// ============================================

class AccountByKeyAPI {
    constructor(proxy) { this.proxy = proxy; }

    /**
     * Find accounts associated with public keys
     * @param {Array<string|PublicKey>} keys - Array of public keys
     * @returns {Promise<{accounts: string[][]}>} - accounts[i] contains accounts for keys[i]
     */
    async getKeyReferences(keys) {
        const keyStrings = keys.map(k => {
            if (typeof k === 'string') return k;
            if (k instanceof PublicKey) return k.toString();
            return String(k);
        });

        try {
            // keys.getKeyReferences(keys) — documented dpixa method
            return await this.proxy.client.keys.getKeyReferences(keyStrings);
        } catch (e) {
            console.warn('[AccountByKeyAPI] getKeyReferences failed:', e.message);
        }

        return { accounts: keys.map(() => []) };
    }

    /**
     * Find account for a single key
     * @param {string|PublicKey} key
     * @returns {Promise<string[]>}
     */
    async findAccountsByKey(key) {
        const result = await this.getKeyReferences([key]);
        return result.accounts[0] || [];
    }
}

// ============================================
// Transaction Status API Group
// ============================================

class TransactionStatusAPI {
    constructor(proxy) { this.proxy = proxy; }

    /**
     * Find transaction status
     * @param {string} transactionId - Transaction ID (40-char hex)
     * @param {string} expiration - Optional expiration time
     * @returns {Promise<{status: string, block_num?: number}>}
     */
    async findTransaction(transactionId, expiration = null) {
        try {
            const params = { transaction_id: transactionId };
            if (expiration) params.expiration = expiration;

            return await this.proxy.client.call('transaction_status_api', 'find_transaction', params);
        } catch (e) {
            console.warn('[TransactionStatusAPI] find_transaction failed:', e.message);

            // Fallback: Try to find in recent blocks
            try {
                const tx = await this.proxy.client.database.getTransaction(transactionId);
                if (tx) {
                    return { status: 'within_irreversible_block' };
                }
            } catch (e2) {}

            return { status: 'unknown' };
        }
    }

    /**
     * Check if a transaction has been confirmed
     * @param {string} transactionId
     * @returns {Promise<boolean>}
     */
    async isConfirmed(transactionId) {
        const result = await this.findTransaction(transactionId);
        const confirmedStatuses = ['within_irreversible_block', 'within_reversible_block'];
        return confirmedStatuses.includes(result.status);
    }

    /**
     * Hivemind's own head block (hive.db_head_state).
     *
     * Tells how far the social-layer index is behind the chain on the node
     * you are connected to. Routing note: pixagram-node's nginx forwards only
     * the `bridge`, `follow_api` and `tags_api` namespaces (plus a list of
     * condenser methods) to hivemind; `hive.db_head_state` reaches hivemind
     * only once `["hive"] = true` is added to `hivemind_apis` in
     * jussi/nginx.conf. Until then hived answers "Could not find API hive"
     * and this resolves null.
     *
     * @returns {Promise<{db_head_block: number, db_head_time: string, db_head_age: number}|null>}
     */
    async getHivemindHead() {
        try {
            const r = await this.proxy.client.call('hive', 'db_head_state', {});
            if (r && Number.isFinite(Number(r.db_head_block))) {
                return {
                    db_head_block: Number(r.db_head_block),
                    db_head_time: r.db_head_time ?? null,
                    db_head_age: Number(r.db_head_age) || 0,
                };
            }
        } catch (_) { /* not routed to hivemind on this node */ }
        return null;
    }

    /**
     * Resolve once hivemind on this node has indexed `blockNum` — the
     * `block_num` a synchronous broadcast returned (`vote_done.blockNum`).
     * After it resolves true, bridge.* and get_active_votes reflect the tx.
     *
     * @param {number} blockNum
     * @param {object} [options]
     * @param {number} [options.tries=10]
     * @param {number} [options.intervalMs=1000]
     * @returns {Promise<{indexed: boolean, head: (number|null), tries: number}>}
     *   `indexed` false with `head` null means the head-state method is not
     *   routed on this node (see getHivemindHead); fall back to
     *   votes.awaitVoteVisible() or a content-specific re-read.
     */
    async awaitHivemindBlock(blockNum, options = {}) {
        const { tries = 10, intervalMs = 1000 } = options;
        const target = Number(blockNum);
        if (!Number.isFinite(target) || target <= 0) {
            return { indexed: false, head: null, tries: 0 };
        }

        let head = null;
        let attempt = 0;
        for (; attempt < tries; attempt++) {
            const state = await this.getHivemindHead();
            if (!state) return { indexed: false, head: null, tries: attempt + 1 };
            head = state.db_head_block;
            if (head >= target) return { indexed: true, head, tries: attempt + 1 };
            if (attempt < tries - 1) {
                await new Promise(resolve => setTimeout(resolve, intervalMs));
            }
        }
        return { indexed: false, head, tries: attempt };
    }
}

// ============================================
// JSON-RPC Meta API Group
// ============================================

/**
 * Node capability & method discovery. Unlike the other API groups, these
 * methods target the node itself — not a specific plugin — and are useful
 * for detecting which APIs a node exposes before calling them. Results are
 * cached aggressively (node capabilities rarely change mid-session).
 */
class JsonRpcAPI {
    constructor(proxy) {
        this.proxy = proxy;
        this._methods = null;       // Cached method list
        this._signatures = new Map(); // Cached per-method signatures
    }

    /**
     * Return the full list of JSON-RPC methods the node exposes, as an
     * array of "namespace.method" strings (jsonrpc.get_methods).
     * Cached for the lifetime of the client.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string[]>}
     */
    async getMethods(forceRefresh = false) {
        if (this._methods && !forceRefresh) return this._methods;
        try {
            const result = await this.proxy.client.call('jsonrpc', 'get_methods');
            this._methods = Array.isArray(result) ? result : [];
        } catch (e) {
            console.warn('[JsonRpcAPI] get_methods failed:', e.message);
            this._methods = [];
        }
        return this._methods;
    }

    /**
     * Return the parameter/return signature for a specific RPC method
     * (jsonrpc.get_signature). Useful for introspection tooling.
     * @param {string} method - e.g. "condenser_api.get_dynamic_global_properties"
     * @returns {Promise<object|null>}
     */
    async getSignature(method) {
        if (!method) return null;
        if (this._signatures.has(method)) return this._signatures.get(method);
        try {
            const result = await this.proxy.client.call('jsonrpc', 'get_signature', { method });
            this._signatures.set(method, result);
            return result;
        } catch (e) {
            console.warn(`[JsonRpcAPI] get_signature(${method}) failed:`, e.message);
        }
        return null;
    }

    /**
     * Convenience: does the node expose a given method?
     * Uses the cached method list (fetching it once if needed).
     * @param {string} method - e.g. "rc_api.list_rc_direct_delegations"
     * @returns {Promise<boolean>}
     */
    async hasMethod(method) {
        const methods = await this.getMethods();
        return methods.includes(method);
    }

    /**
     * List which namespaces (API plugins) the node exposes.
     * Derived from get_methods.
     * @returns {Promise<string[]>}
     */
    async getNamespaces() {
        const methods = await this.getMethods();
        const ns = new Set();
        for (const m of methods) {
            const dot = m.indexOf('.');
            if (dot > 0) ns.add(m.slice(0, dot));
        }
        return Array.from(ns).sort();
    }

    /**
     * Clear the method/signature cache. Call after a node switch.
     */
    clearCache() {
        this._methods = null;
        this._signatures.clear();
    }
}

// ============================================
// Rewards API Group
// ============================================

/**
 * Reward-curve simulation. Currently exposes simulate_curve_payouts, which
 * is useful for "if you voted now, you would earn ~X" UX previews without
 * actually casting a vote.
 */
class RewardsAPI {
    constructor(proxy) { this.proxy = proxy; }

    /**
     * Simulate author/curation payouts under the current reward curve
     * (rewards_api.simulate_curve_payouts). Pass either a post's
     * [author, permlink] or a hypothetical rshares value; the node returns
     * the projected split.
     *
     * Note: method availability varies by node. If the node does not expose
     * rewards_api, this returns null rather than throwing — callers should
     * treat a null return as "simulation unavailable".
     *
     * @param {object} params
     * @param {string} [params.variableReward] - Hypothetical rshares as a string
     * @param {Array<{author:string, permlink:string}>} [params.posts] - Specific posts
     * @returns {Promise<object|null>}
     */
    async simulateCurvePayouts({ variableReward, posts } = {}) {
        const apiParams = {};
        if (variableReward !== undefined) apiParams.variable_reward = String(variableReward);
        if (Array.isArray(posts) && posts.length) {
            apiParams.posts = posts.map(p => ({
                author: normalizeAccount(p.author),
                permlink: p.permlink
            }));
        }
        try {
            return await this.proxy.client.call('rewards_api', 'simulate_curve_payouts', apiParams);
        } catch (e) {
            console.warn('[RewardsAPI] simulate_curve_payouts failed:', e.message);
        }
        return null;
    }
}

// ============================================
// Translation API Group
// ============================================

/**
 * Machine translation of on-chain content through the Pixagram translation
 * Worker (Cloudflare, origin-locked to pixagram.com) and its Hugging Face
 * Space (TranslateGemma on CPU).
 *
 * The Worker is given the RAW markdown — the exact bytes getContent() returns
 * with { raw: true } — since only the source still has the structure the
 * Worker keeps out of the model's reach (code, links, images, @mentions,
 * HTML). Its output is untrusted text exactly like a chain body, so it goes
 * through the SAME SanitizationPipeline as getContent(): the translated
 * markdown takes the place of `body` (and `title`) in the raw chain payload,
 * and that payload is sanitized as a whole. Components then apply their own
 * render + boundary guard to `entity.body`, as for any other post.
 *
 * The Worker client (./pixa-translate.js) is loaded on first use.
 */
class TranslationAPI {
    constructor(proxy) {
        this.proxy = proxy;
        /** @private { endpoint, siteKey, translator } — rebuilt when the config changes */
        this._client = null;
    }

    /** Worker URL ('' = translation disabled). */
    get endpoint() {
        return (this.proxy.config.TRANSLATE_ENDPOINT || '').replace(/\/+$/, '');
    }

    /** @param {string} url  Worker URL, '' to disable translation */
    setEndpoint(url) {
        this.proxy.config.TRANSLATE_ENDPOINT = typeof url === 'string' ? url : '';
        this._client = null;
    }

    /**
     * Same language for a reader? 'pt-BR' and 'pt-PT' are; the two Chinese
     * scripts ('zh-Hans', 'zh-Hant') are not.
     * @param {string} a
     * @param {string} b
     * @returns {boolean}
     */
    sameLanguage(a, b) {
        if (!a || !b) return false;
        const x = String(a).toLowerCase();
        const y = String(b).toLowerCase();
        if (x === y) return true;
        const base = x.split('-')[0];
        return base === y.split('-')[0] && base !== 'zh';
    }

    /** @private */
    async _translator() {
        const endpoint = this.endpoint;
        const siteKey = this.proxy.config.TRANSLATE_TURNSTILE_SITE_KEY || '';
        if (!endpoint) throw new PixaAPIError('Translation is not configured', 'TRANSLATE_NOT_CONFIGURED');
        const c = this._client;
        if (c && c.endpoint === endpoint && c.siteKey === siteKey) return c.translator;
        const mod = await JSLoader(() => import('./pixa-translate.js'));
        const translator = mod.createTranslator({ endpoint, turnstileSiteKey: siteKey });
        this._client = { endpoint, siteKey, translator };
        return translator;
    }

    /**
     * Languages the translator offers, for pickers.
     * @returns {Promise<Array<{code: string, name: string, native: string}>>}
     */
    async languages() {
        const translator = await this._translator();
        return translator.languages();
    }

    /**
     * Translate a post or a comment and return it sanitized, like getContent().
     *
     * @param {string} author
     * @param {string} permlink
     * @param {object} options
     * @param {string} options.target  reader's language: 'fr', 'pt-BR', 'zh-TW'… (normalised by the Worker)
     * @param {string} [options.source='auto']
     * @param {AbortSignal} [options.signal]
     * @param {(p: {entity: object, done: number, total: number}) => void} [options.onProgress]
     *        the document so far (translated paragraphs, the rest still original),
     *        already through the SanitizationPipeline; at most one call per
     *        `progressIntervalMs`, since each one is a full render
     * @param {(s: {state: string, retryIn: number}) => void} [options.onStatus]
     *        the Space is waking up or busy; the Worker keeps retrying
     * @param {number} [options.progressIntervalMs=300]
     * @returns {Promise<{entity: object, source: string|null, target: string, partial: boolean, cached: boolean}>}
     *        `entity` has the shape getContent() returns; `entity.body` is sanitized HTML
     */
    async translateContent(author, permlink, options = {}) {
        const { target, source = 'auto', signal, onProgress, onStatus, progressIntervalMs = 300 } = options;
        if (!target) throw new PixaAPIError('A target language is required', 'TRANSLATE_NO_TARGET');
        // FAIL-CLOSED, as getContent(): nothing leaves this layer unsanitized.
        const pipeline = this.proxy.sanitizationPipeline;
        if (!pipeline) throw new PixaAPIError('Content sanitizer not ready', 'SANITIZER_NOT_READY');

        const raw = await this.proxy.content.getContent(author, permlink, { raw: true });
        if (!raw) throw new PixaAPIError('Content not found', 'NOT_FOUND', { author, permlink });
        if (typeof raw.body !== 'string' || !raw.body.trim() || detectContentType(raw.body) === 'pixel_art') {
            throw new PixaAPIError('Nothing to translate (empty body or pixel art)', 'TRANSLATE_NO_TEXT');
        }
        if (signal && signal.aborted) throw signal.reason || new PixaAPIError('Translation aborted', 'ABORTED');
        const translator = await this._translator();

        // The chain payload with the translated text in place of the original;
        // every other field (json_metadata, votes, payouts…) is the chain's own
        // and goes through the same validators.
        const render = (body, title) => {
            const entity = pipeline.sanitizeContent({ ...raw, body, title });
            if (!entity) throw new PixaAPIError('Translated content failed sanitization', 'TRANSLATE_SANITIZE_FAILED');
            return entity;
        };

        // Progress events carry the whole document so far; rendering one is a
        // full sanitization, so bursts (paragraphs answered from the cache)
        // are coalesced to the latest one.
        let latest = null;
        let timer = null;
        let lastEmit = 0;
        let finished = false;
        const emit = () => {
            timer = null;
            if (finished || !latest) return;
            const p = latest;
            latest = null;
            lastEmit = Date.now();
            try {
                onProgress({ entity: render(p.markdown, raw.title), done: p.done, total: p.total });
            } catch (e) {
                console.warn('[TranslationAPI] progress render failed:', e.message);
            }
        };
        const progress = typeof onProgress === 'function'
            ? (p) => {
                latest = p;
                if (!timer) timer = setTimeout(emit, Math.max(0, lastEmit + progressIntervalMs - Date.now()));
            }
            : undefined;

        let body;
        try {
            body = await translator.translate(raw.body, { target, source, signal, onProgress: progress, onStatus });
        } finally {
            finished = true;
            if (timer) clearTimeout(timer);
        }

        // The title goes after the body, in the language detected on the body:
        // a few words alone are too little to detect from. Best effort — the
        // original title stays if this fails.
        let title = raw.title || '';
        if (title && !this.sameLanguage(body.source, body.target)) {
            try {
                const t = await translator.translate(title, { target, source: body.source || source, signal });
                let text = t && typeof t.markdown === 'string' ? t.markdown.trim() : '';
                // The model ends sentences with a period; a title that had none keeps none.
                if (!/[.!?。…]$/.test(title.trim()) && /[.。]$/.test(text) && !/\.\.$/.test(text)) text = text.slice(0, -1);
                if (text) title = text;
            } catch (e) {
                if (signal && signal.aborted) throw e;
                console.warn('[TranslationAPI] title translation failed:', e.message);
            }
        }

        return {
            entity: render(body.markdown, title),
            source: body.source || null,
            target: body.target || target,
            partial: Boolean(body.partial),
            cached: Boolean(body.cached),
        };
    }
}

// ============================================
// NFT API Group
// ============================================

/** The hardfork that enables nft_operation. */
const NFT_HARDFORK = 31;

/**
 * nft_operation's actions and the tag condenser_api reads each under: an
 * action goes out as `[tag, payload]` (the `{ type, value }` form that
 * database_api writes is refused there).
 */
const NFT_ACTION_TAG = Object.freeze({ nft_mint: 0, nft_list: 1, nft_unlist: 2, nft_buy: 3, nft_transfer: 4 });

/** Limits of hardfork 31, checked before a key is asked for; get_nft_params answers the ones in force. */
const NFT_HF31_LIMITS = Object.freeze({ max_editions: 10000, max_royalty: 2500, max_license_length: 72 * 1024 });

/** The node holds "never" as the latest time it can (2106-02-07T06:28:15); from there on an offer has no end. */
const NFT_NEVER_MS = 4294967295000;
/** The latest expiration the node reads from JSON (2038-01-19T03:14:07). */
const NFT_LATEST_EXPIRATION_MS = 2147483647000;

const NFT_HISTORY_TYPES = new Set(['mint', 'list', 'unlist', 'sale', 'transfer', 'burn']);

/** "@author/permlink/N" */
function nftIdOf(author, permlink, edition = 0) {
    return `@${author}/${permlink}/${edition}`;
}

// Format checks of what the node and the indexer answer about NFTs. Like
// VALIDATORS: structured chain data is validated field by field, never spread.
const NFT_SAFE = {
    /** A whole number from 0, or 0. */
    count: (v) => {
        const n = typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v;
        return (typeof n === 'number' && Number.isInteger(n) && n >= 0) ? n : 0;
    },
    /** An edition number: 0 (the NFT, its reserve) to 10,000, or null. */
    edition: (v) => ((typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10000) ? v : null),
    /** "5.000 PXS" from a string, a dpixa Asset or nothing; null when it is not an amount. */
    amount: (v) => {
        if (v === null || v === undefined) return null;
        const s = typeof v === 'string' ? v : (typeof v.toString === 'function' ? String(v) : '');
        const safe = VALIDATORS.safe_asset(s);
        return safe ? translateAssetFromChain(safe) : null;
    },
    /** "@author/permlink/N", or null. */
    id: (s) => ((typeof s === 'string'
        && /^@[a-z][a-z0-9.\-]{2,15}\/[a-z0-9][a-z0-9\-]{0,255}\/(0|[1-9][0-9]{0,4})$/.test(s)) ? s : null),
    sha256: (s) => ((typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)) ? s : ''),
    /** When an offer ends, in ms; 0 for an offer that never does (or no time at all). */
    expiration: (s) => {
        const ms = VALIDATORS.safe_timestamp(s);
        return ms > 0 && ms < NFT_NEVER_MS ? ms : 0;
    },
    /** An opaque paging cursor, or null. */
    cursor: (s) => ((typeof s === 'string' && /^[A-Za-z0-9_.:\-]{1,96}$/.test(s)) ? s : null),
};

/** The terms of an NFT, fixed at mint (pixamind_nft). null when the row is not one. */
function sanitizeNftTerms(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const author = VALIDATORS.safe_username_js(raw.author);
    const permlink = VALIDATORS.safe_permlink(raw.permlink);
    if (!author || !permlink) return null;
    return {
        nft_id: nftIdOf(author, permlink, 0),
        author,
        permlink,
        minted: VALIDATORS.safe_timestamp(raw.minted),
        mint_block: NFT_SAFE.count(raw.mint_block),
        editions: NFT_SAFE.count(raw.editions),
        royalty: Math.min(10000, NFT_SAFE.count(raw.royalty)),   // basis points
        mint_fee: NFT_SAFE.amount(raw.mint_fee) || '0.000 PXS',
        license_size: NFT_SAFE.count(raw.license_size),
        license_sha256: NFT_SAFE.sha256(raw.license_sha256),
        post_exists: raw.post_exists !== false,
    };
}

/**
 * One edition as the indexer shows it — or the offer of the reserve, which
 * has the same shape with edition 0 (`reserve`, `copies`, `next`). A value
 * that does not apply is null / 0 / false. null when the row is not one.
 */
function sanitizeNftEdition(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const author = VALIDATORS.safe_username_js(raw.author);
    const permlink = VALIDATORS.safe_permlink(raw.permlink);
    const edition = NFT_SAFE.edition(raw.edition);
    const owner = VALIDATORS.safe_username_js(raw.owner);
    if (!author || !permlink || edition === null || !owner) return null;
    const listed = raw.listed === true;
    const price = listed ? NFT_SAFE.amount(raw.price) : null;
    return {
        nft_id: nftIdOf(author, permlink, edition),
        author,
        permlink,
        edition,
        owner,
        burned: raw.burned === true || owner === 'null',
        acquired: VALIDATORS.safe_timestamp(raw.acquired),
        // An offer without a readable price cannot be taken: not listed.
        listed: listed && price !== null,
        price,
        expiration: listed ? NFT_SAFE.expiration(raw.expiration) : 0,
        listed_at: listed ? VALIDATORS.safe_timestamp(raw.listed_at) : 0,
        sales: NFT_SAFE.count(raw.sales),
        volume: NFT_SAFE.amount(raw.volume) || '0.000 PXS',
        royalties: NFT_SAFE.amount(raw.royalties) || '0.000 PXS',
        last_sale_price: NFT_SAFE.amount(raw.last_sale_price),
        last_sale: VALIDATORS.safe_timestamp(raw.last_sale),
        // In the creator's reserve: never left them, no offer of its own.
        reserve: raw.reserve === true,
        // The offer of the reserve only: how many editions it covers, and
        // the one the next buyer gets.
        copies: NFT_SAFE.count(raw.copies),
        next: NFT_SAFE.id(raw.next),
    };
}

/** An NFT with its terms and the market summary of its page (pixamind_nft.get_nfts, ".../0"). */
function sanitizeNft(raw) {
    const terms = sanitizeNftTerms(raw);
    if (!terms) return null;

    let floor = null;
    if (raw.floor && typeof raw.floor === 'object') {
        const price = NFT_SAFE.amount(raw.floor.price);
        const ids = Array.isArray(raw.floor.nft_ids) ? raw.floor.nft_ids.map(NFT_SAFE.id).filter(Boolean).slice(0, 100) : [];
        if (price) floor = { price, copies: NFT_SAFE.count(raw.floor.copies), nft_ids: ids };
    }
    let lastSale = null;
    if (raw.last_sale && typeof raw.last_sale === 'object') {
        const price = NFT_SAFE.amount(raw.last_sale.price);
        if (price) {
            lastSale = { price, edition: NFT_SAFE.edition(raw.last_sale.edition) || 0, time: VALIDATORS.safe_timestamp(raw.last_sale.time) };
        }
    }
    const reserveOffer = sanitizeNftEdition(raw.reserve_offer);

    return {
        ...terms,
        copies: NFT_SAFE.count(raw.copies) || terms.editions,
        for_sale: NFT_SAFE.count(raw.for_sale),
        listed: NFT_SAFE.count(raw.listed),
        reserve: NFT_SAFE.count(raw.reserve),
        burned: NFT_SAFE.count(raw.burned),
        held_by_creator: NFT_SAFE.count(raw.held_by_creator),
        sales: NFT_SAFE.count(raw.sales),
        volume: NFT_SAFE.amount(raw.volume) || '0.000 PXS',
        royalties: NFT_SAFE.amount(raw.royalties) || '0.000 PXS',
        reserve_offer: reserveOffer && reserveOffer.listed ? reserveOffer : null,
        floor,
        last_sale: lastSale,
    };
}

/** An NFT an account holds editions of (pixamind_nft.list_owned). null when the row is not one. */
function sanitizeOwnedNft(raw) {
    const nft = sanitizeNftTerms(raw && raw.nft);
    const held = NFT_SAFE.count(raw && raw.held);
    if (!nft || held < 1) return null;
    return {
        nft,
        held,                                                     // editions held, a creator's reserve included
        listed: Math.min(held, NFT_SAFE.count(raw.listed)),       // of those, offered on their own
        acquired: VALIDATORS.safe_timestamp(raw.acquired),        // the latest of them
    };
}

/** One event of an NFT's history (pixamind_nft.get_history). null when the row is not one. */
function sanitizeNftEvent(raw) {
    if (!raw || typeof raw !== 'object' || !NFT_HISTORY_TYPES.has(raw.type)) return null;
    const author = VALIDATORS.safe_username_js(raw.author);
    const permlink = VALIDATORS.safe_permlink(raw.permlink);
    const account = VALIDATORS.safe_username_js(raw.account);
    if (!author || !permlink || !account) return null;
    // Left out for the mint and for the reserve's offer: edition 0.
    const edition = NFT_SAFE.edition(raw.edition) || 0;
    return {
        id: typeof raw.id === 'string' && /^\d{1,24}$/.test(raw.id) ? raw.id : '',
        block_num: NFT_SAFE.count(raw.block_num),
        timestamp: VALIDATORS.safe_timestamp(raw.timestamp),
        type: raw.type,
        nft_id: nftIdOf(author, permlink, edition),
        author,
        permlink,
        edition,
        account,                                                  // minter, owner, buyer, giver
        seller: VALIDATORS.safe_username_js(raw.seller) || '',    // a sale's previous owner
        to: VALIDATORS.safe_username_js(raw.to) || '',            // a gift's receiver
        price: NFT_SAFE.amount(raw.price),
        royalty: NFT_SAFE.amount(raw.royalty),                    // a sale's part paid to the creator
        expiration: NFT_SAFE.expiration(raw.expiration),
        editions: NFT_SAFE.count(raw.editions),                   // mint only
        royalty_rate: Math.min(10000, NFT_SAFE.count(raw.royalty_rate)),
        fee: NFT_SAFE.amount(raw.fee),
    };
}

/**
 * NFTs (`api.nft`, v4.12.0, chain hardfork 31).
 *
 * An author mints one of their root posts in 1 to 10,000 editions; each
 * edition has one owner at a time and is offered at a fixed price, bought,
 * given away or burned. All of it is ONE chain operation, `nft` (37), that
 * carries one action and is signed with the ACTIVE key of the account that
 * acts. "@author/permlink/0" names the NFT, "@author/permlink/N" its edition
 * N; edition 0 also stands for the creator's reserve — the editions that
 * never left them and have no offer of their own — in offers and purchases.
 *
 * Two sources answer the reads, and they are not interchangeable:
 *   - the CHAIN (database_api, through dpixa's client.nft) says what holds at
 *     head block, which is what an action is checked against: getStatus(),
 *     isMinted(), getChainState(). Read it right before asking anyone to sign;
 *   - the INDEXER (pixamind_nft, through client.pixamind) says what a page
 *     shows — the market summary, the editions page by page, the history, the
 *     license text: getNft(), listEditions(), getHistory(), getLicense(); and
 *     what a wallet shows: listOwned(), listCreated(), getAccountHistory(),
 *     describe(). It trails the chain by a block or two: after an action, wait
 *     for its block (awaitIndexed) before reading it again.
 *
 * Every row either source answers is validated field by field (NFT_SAFE and
 * the sanitizeNft* functions above): names, permlinks, ids, amounts and
 * times. Times are integer milliseconds, amounts "5.000 PXS" strings, an
 * offer's `expiration` 0 when it never ends. The license text is returned as
 * the plain string it is: show it as text, never as markup.
 *
 * The reads throw when the node cannot answer (so a caller can tell "not
 * minted" from "could not be read"); the actions resolve once the
 * transaction is in a block, with { id, block_num, trx_num }, and then emit
 * `nft_minted`, `nft_listed`, `nft_unlisted`, `nft_sold`, `nft_transferred`
 * or `nft_burned` — the indexer's own event names — with { account, author,
 * permlink, edition, …, result, blockNum }. An nft operation is never queued
 * offline: it pays or moves value, and its price is only right now.
 */
class NftAPI {
    constructor(proxy) { this.proxy = proxy; }

    /** dpixa's chain helper (client.nft, dpixa >= 1.7.0). @private */
    _chain() {
        const nft = this.proxy.client?.nft;
        if (!nft || typeof nft.find !== 'function') {
            throw new PixaAPIError('NFTs need @pixagram/dpixa 1.7.0 or later', 'NOT_SUPPORTED');
        }
        return nft;
    }

    /** dpixa's indexer helper (client.pixamind). @private */
    _indexer() {
        const pixamind = this.proxy.client?.pixamind;
        if (!pixamind || typeof pixamind.getNfts !== 'function') {
            throw new PixaAPIError('NFTs need @pixagram/dpixa 1.7.0 or later', 'NOT_SUPPORTED');
        }
        return pixamind;
    }

    /** author + permlink of a post, validated; throws on anything else. @private */
    _post(author, permlink) {
        const normalizedAuthor = normalizeAccount(author);
        if (!normalizedAuthor || VALIDATORS.safe_username_js(normalizedAuthor) !== normalizedAuthor) {
            throw new PixaAPIError('Invalid author', 'INVALID_ACCOUNT', { author });
        }
        if (typeof permlink !== 'string' || VALIDATORS.safe_permlink(permlink) !== permlink) {
            throw new PixaAPIError('Invalid permlink', 'INVALID_PARAMS', { permlink });
        }
        return { author: normalizedAuthor, permlink };
    }

    /** An edition number an action can name: 0 (the reserve) when allowed, else 1 to 10,000. @private */
    _edition(edition, { reserve = false } = {}) {
        const n = NFT_SAFE.edition(edition);
        if (n === null || (n === 0 && !reserve)) {
            throw new PixaAPIError(
                reserve ? 'An edition is numbered 1 to 10,000 (0 is the reserve)' : 'An edition is numbered 1 to 10,000',
                'INVALID_PARAMS', { edition });
        }
        return n;
    }

    /** A price as the chain takes it: PXS, three decimals, above zero. @private */
    _price(price, what = 'price') {
        const SUPRA = CONFIG.ASSET_SUPRA;   // [on-chain symbol, display symbol]
        const parsed = typeof price === 'string' ? /^(\d{1,12})\.(\d{3}) ([A-Z]{3,6})$/.exec(price) : null;
        if (!parsed || (parsed[3] !== SUPRA[0] && parsed[3] !== SUPRA[1])) {
            throw new PixaAPIError(`An NFT ${what} is in ${SUPRA[1]}, written like "5.000 ${SUPRA[1]}"`, 'INVALID_AMOUNT', { [what]: price });
        }
        if (Number(parsed[1]) === 0 && Number(parsed[2]) === 0) {
            throw new PixaAPIError(`An NFT ${what} starts at 0.001 ${SUPRA[1]}`, 'INVALID_AMOUNT', { [what]: price });
        }
        return translateAssetToChain(price);
    }

    /** An offer's end as the node reads it ("2027-02-01T00:00:00"), or undefined for an offer that never ends. @private */
    _expiration(expiration) {
        if (expiration === undefined || expiration === null || expiration === '' || expiration === 0) return undefined;
        const ms = typeof expiration === 'number' ? expiration : VALIDATORS.safe_timestamp(expiration);
        if (!Number.isFinite(ms) || ms <= Date.now()) {
            throw new PixaAPIError('An offer has to end in the future', 'INVALID_PARAMS', { expiration });
        }
        if (ms > NFT_LATEST_EXPIRATION_MS) {
            throw new PixaAPIError('An offer can end on 2038-01-19 at the latest; leave the end out for one that never expires', 'INVALID_PARAMS', { expiration });
        }
        return new Date(ms).toISOString().slice(0, 19);
    }

    /** Emit one of the nft_* events once an action is in a block. @private */
    _emit(event, payload, result) {
        if (!this.proxy.eventEmitter) return;
        try {
            this.proxy.eventEmitter.emit(event, {
                ...payload,
                result,
                blockNum: Number.isInteger(result?.block_num) ? result.block_num : null,
            });
        } catch (_) { /* a listener's error is not the action's */ }
    }

    // ── Reads: the chain (head block) ───────────────────────────────────────

    /**
     * The limits and the mint fee nft operations are checked against at head
     * block (database_api.get_nft_params).
     * @returns {Promise<{mint_fee_per_edition: string, max_editions: number, max_royalty: number, max_license_length: number, price_symbols: string[]}>}
     */
    async getParams() {
        const raw = await this._chain().getParams();
        const fee = NFT_SAFE.amount(raw?.mint_fee_per_edition);
        if (!fee) throw new PixaAPIError('The node answered no NFT mint fee', 'INVALID_RESPONSE');
        return {
            mint_fee_per_edition: fee,
            max_editions: NFT_SAFE.count(raw.max_editions) || NFT_HF31_LIMITS.max_editions,
            max_royalty: Math.min(10000, NFT_SAFE.count(raw.max_royalty)),
            max_license_length: NFT_SAFE.count(raw.max_license_length) || NFT_HF31_LIMITS.max_license_length,
            price_symbols: Array.isArray(raw.price_symbols)
                ? raw.price_symbols.filter(s => typeof s === 'string' && /^[A-Z]{3,6}$/.test(s)).map(s => ASSET_MAP_FROM_CHAIN[s] || s)
                : [],
        };
    }

    /**
     * Whether NFTs can be used on this node now. Never throws.
     *
     *   supported    the node answers the NFT parameters (a node of hardfork
     *                31 does, before the hardfork is live too)
     *   active       true once hardfork 31 is live, false before; null when
     *                the node's hardfork could not be read (the chain then has
     *                the last word: it refuses an nft operation before it)
     *   activatesAt  ms, when `active` is false and hardfork 31 is the next
     *                one scheduled; else 0
     *   params       getParams(), or null
     *
     * @returns {Promise<{supported: boolean, active: (boolean|null), activatesAt: number, params: (object|null)}>}
     */
    async getStatus() {
        let params = null;
        try { params = await this.getParams(); } catch (_) { /* an older node, or none */ }
        if (!params) return { supported: false, active: false, activatesAt: 0, params: null };

        let active = null;
        let activatesAt = 0;
        const minorOf = (version) => {
            const m = typeof version === 'string' ? /^\d+\.(\d+)\.\d+$/.exec(version) : null;
            return m ? Number(m[1]) : null;
        };
        const props = await this.proxy.database.getHardforkProperties();   // null when it cannot be read
        if (props && Number.isInteger(Number(props.last_hardfork))) {
            active = Number(props.last_hardfork) >= NFT_HARDFORK;
            if (!active && minorOf(props.next_hardfork) === NFT_HARDFORK) {
                activatesAt = VALIDATORS.safe_timestamp(props.next_hardfork_time);
            }
        } else {
            try {
                const minor = minorOf(await this.proxy.client.call('condenser_api', 'get_hardfork_version', []));
                if (minor !== null) active = minor >= NFT_HARDFORK;
            } catch (_) { /* stays unknown */ }
        }
        return { supported: true, active, activatesAt, params };
    }

    /**
     * What the chain holds of an NFT, and of one of its editions, at head
     * block (database_api.find_nfts) — read it before offering to buy, sell
     * or give: an action is checked against exactly this.
     *
     *   nft      null when the post is not minted; else its terms and its
     *            reserve: `reserve` (editions in it), `reserve_next` (the one
     *            the next buyer of edition 0 gets), `reserve_listed`,
     *            `reserve_price`, `reserve_expiration`
     *   edition  for `edition` >= 1: its `owner`, `burned`, `listed`, `price`,
     *            `expiration`; null for edition 0 or an edition that does not
     *            exist. An edition nothing ever happened to is its creator's.
     *
     * @param {string} author
     * @param {string} permlink
     * @param {number} [edition=0]
     * @returns {Promise<{nft: (object|null), edition: (object|null)}>}
     */
    async getChainState(author, permlink, edition = 0) {
        const post = this._post(author, permlink);
        const n = this._edition(edition, { reserve: true });
        const found = await this._chain().find([nftIdOf(post.author, post.permlink, n)]);
        const rawNft = Array.isArray(found?.nfts) ? found.nfts[0] : null;
        if (!rawNft || rawNft.author !== post.author || rawNft.permlink !== post.permlink) return { nft: null, edition: null };

        const reserveListed = rawNft.reserve_listed === true;
        const reservePrice = reserveListed ? NFT_SAFE.amount(rawNft.reserve_price) : null;
        const nft = {
            nft_id: nftIdOf(post.author, post.permlink, 0),
            author: post.author,
            permlink: post.permlink,
            minted: VALIDATORS.safe_timestamp(rawNft.mint_time),
            editions: NFT_SAFE.count(rawNft.editions),
            royalty: Math.min(10000, NFT_SAFE.count(rawNft.royalty)),
            license_size: NFT_SAFE.count(rawNft.license_size),
            license_sha256: NFT_SAFE.sha256(rawNft.license_sha256),
            reserve: NFT_SAFE.count(rawNft.reserve),
            reserve_next: NFT_SAFE.edition(rawNft.reserve_next) || 0,
            reserve_listed: reserveListed && reservePrice !== null,
            reserve_price: reservePrice,
            reserve_expiration: reserveListed ? NFT_SAFE.expiration(rawNft.reserve_expiration) : 0,
        };

        let copy = null;
        const rawCopy = n > 0 && Array.isArray(found.editions) ? found.editions.find(e => e && e.edition === n) : null;
        if (rawCopy) {
            const owner = VALIDATORS.safe_username_js(rawCopy.owner);
            const listed = rawCopy.listed === true;
            const price = listed ? NFT_SAFE.amount(rawCopy.price) : null;
            if (owner) {
                copy = {
                    nft_id: nftIdOf(post.author, post.permlink, n),
                    edition: n,
                    owner,
                    burned: rawCopy.burned === true || owner === 'null',
                    acquired: VALIDATORS.safe_timestamp(rawCopy.acquired),
                    listed: listed && price !== null,
                    price,
                    expiration: listed ? NFT_SAFE.expiration(rawCopy.expiration) : 0,
                };
            }
        }
        return { nft, edition: copy };
    }

    /**
     * Whether a post is minted, as the chain says at head block — the answer
     * to ask before a mint (the indexer's `nft_minted` trails by a block or two).
     * @returns {Promise<boolean>}
     */
    async isMinted(author, permlink) {
        return (await this.getChainState(author, permlink, 0)).nft !== null;
    }

    // ── Reads: the indexer (what a page shows) ──────────────────────────────

    /**
     * One NFT with its terms and its market summary (pixamind_nft.get_nfts):
     * `copies`, `for_sale`, `listed`, `reserve`, `burned`, `held_by_creator`,
     * `sales`, `volume`, `royalties`, and when they apply `reserve_offer`
     * (the reserve can be bought now: `price`, `copies`, `next`), `floor`
     * ({ price, copies, nft_ids } — the lowest price and the ids to buy at
     * it, ".../0" being the reserve) and `last_sale` ({ price, edition, time }).
     * @returns {Promise<object|null>} null when the post is not minted
     */
    async getNft(author, permlink) {
        const post = this._post(author, permlink);
        const raw = await this._indexer().getNft(post.author, post.permlink);
        return sanitizeNft(raw);
    }

    /**
     * The editions of one NFT, page by page (pixamind_nft.list_editions).
     *
     * @param {string} author
     * @param {string} permlink
     * @param {object} [options]
     * @param {'number'|'price'} [options.sort='number'] — `number`: every
     *        edition in order, those of the reserve with `reserve: true`;
     *        `price`: what can be bought now, cheapest first, the offered
     *        reserve as one entry (edition 0, with `copies` and `next`)
     * @param {string} [options.owner] — keep one account's editions
     * @param {number} [options.limit=25] — 1 to 100
     * @param {string} [options.start] — `next_start` of the previous page
     * @returns {Promise<{editions: object[], next_start: (string|null), has_more: boolean}>}
     */
    async listEditions(author, permlink, options = {}) {
        const post = this._post(author, permlink);
        const query = {
            nft: nftIdOf(post.author, post.permlink, 0),
            sort: options.sort === 'price' ? 'price' : 'number',
            limit: Math.max(1, Math.min(100, parseInt(options.limit, 10) || 25)),
        };
        if (options.owner) {
            const owner = normalizeAccount(options.owner);
            if (!owner) throw new PixaAPIError('Invalid owner', 'INVALID_ACCOUNT', { owner: options.owner });
            query.owner = owner;
        }
        const start = NFT_SAFE.cursor(options.start);
        if (start) query.start = start;

        const raw = await this._indexer().listNftEditions(query);
        const editions = Array.isArray(raw?.editions) ? raw.editions.map(sanitizeNftEdition).filter(Boolean) : [];
        const next = NFT_SAFE.cursor(raw?.next_start);
        return { editions, next_start: next, has_more: raw?.has_more === true && next !== null };
    }

    /**
     * The history of an NFT (every edition), or of one of its editions (that
     * edition and the mint), newest first: mints, offers, withdrawals, sales,
     * gifts and burns (pixamind_nft.get_history).
     *
     * @param {string} author
     * @param {string} permlink
     * @param {object} [options]
     * @param {number} [options.edition=0] — 0 for the whole NFT
     * @param {number} [options.limit=20] — 1 to 100
     * @param {string} [options.start] — `next_start` of the previous page
     * @returns {Promise<{history: object[], next_start: (string|null), has_more: boolean}>}
     */
    async getHistory(author, permlink, options = {}) {
        const post = this._post(author, permlink);
        const edition = this._edition(options.edition || 0, { reserve: true });
        const query = {
            nft: nftIdOf(post.author, post.permlink, edition),
            limit: Math.max(1, Math.min(100, parseInt(options.limit, 10) || 20)),
        };
        const start = NFT_SAFE.cursor(options.start);
        if (start) query.start = start;

        const raw = await this._indexer().getNftHistory(query);
        const history = Array.isArray(raw?.history) ? raw.history.map(sanitizeNftEvent).filter(Boolean) : [];
        const next = NFT_SAFE.cursor(raw?.next_start);
        return { history, next_start: next, has_more: raw?.has_more === true && next !== null };
    }

    /**
     * The full license text of an NFT, as its mint carried it, with its size
     * and the SHA-256 the chain keeps of it (pixamind_nft.get_license). The
     * text is untrusted: show it as text. Hashing it and comparing with
     * getChainState().nft.license_sha256 proves it is the text that was minted.
     * @returns {Promise<{license: string, license_size: number, license_sha256: string}|null>} null when the post is not minted
     */
    async getLicense(author, permlink) {
        const post = this._post(author, permlink);
        const raw = await this._indexer().getNftLicense(nftIdOf(post.author, post.permlink, 0));
        if (!raw || typeof raw.license !== 'string') return null;
        return {
            license: raw.license,
            license_size: NFT_SAFE.count(raw.license_size),
            license_sha256: NFT_SAFE.sha256(raw.license_sha256),
        };
    }

    /** An account name a list can be asked for; throws on anything else. @private */
    _holder(account) {
        const name = normalizeAccount(account);
        if (!name || VALIDATORS.safe_username_js(name) !== name) {
            throw new PixaAPIError('Invalid account', 'INVALID_ACCOUNT', { account });
        }
        return name;
    }

    /** { limit, start? } of a list of an account's NFTs. @private */
    _page(options) {
        const query = { limit: Math.max(1, Math.min(100, parseInt(options.limit, 10) || 100)) };
        const start = NFT_SAFE.cursor(options.start);
        if (start) query.start = start;
        return query;
    }

    /**
     * The NFTs an account holds editions of, latest acquisition first
     * (pixamind_nft.list_owned): the terms (`nft`), how many editions it
     * holds (`held`; a creator holds the ones that never left them), how many
     * of those it offers on their own (`listed`) and when it got the latest
     * (`acquired`). No price: describe() has the market summary.
     *
     * @param {string} account
     * @param {object} [options]
     * @param {number} [options.limit=100] — 1 to 100
     * @param {string} [options.start] — `next_start` of the previous page
     * @returns {Promise<{nfts: object[], next_start: (string|null), has_more: boolean}>}
     */
    async listOwned(account, options = {}) {
        const raw = await this._indexer().listOwnedNfts(this._holder(account), this._page(options));
        const nfts = Array.isArray(raw?.nfts) ? raw.nfts.map(sanitizeOwnedNft).filter(Boolean) : [];
        const next = NFT_SAFE.cursor(raw?.next_start);
        return { nfts, next_start: next, has_more: raw?.has_more === true && next !== null };
    }

    /**
     * The NFTs an account minted, newest first, each with its market summary
     * (as getNft() answers it), and how many there are in all (`total`) —
     * whoever holds their editions today (pixamind_nft.list_created).
     *
     * @param {string} account
     * @param {object} [options] — as listOwned()
     * @returns {Promise<{nfts: object[], total: number, next_start: (string|null), has_more: boolean}>}
     */
    async listCreated(account, options = {}) {
        const raw = await this._indexer().listCreatedNfts(this._holder(account), this._page(options));
        const nfts = Array.isArray(raw?.nfts) ? raw.nfts.map(sanitizeNft).filter(Boolean) : [];
        const next = NFT_SAFE.cursor(raw?.next_start);
        return {
            nfts,
            total: Math.max(nfts.length, NFT_SAFE.count(raw?.total)),
            next_start: next,
            has_more: raw?.has_more === true && next !== null,
        };
    }

    /**
     * The NFT events an account took part in, on either side, newest first:
     * what it minted, offered, bought, sold, gave and was given
     * (pixamind_nft.get_history by account). Events as getHistory() answers
     * them: a sale's `account` is the buyer and `seller` the previous owner, a
     * gift's `account` the giver and `to` the receiver.
     *
     * @param {string} account
     * @param {object} [options]
     * @param {number} [options.limit=500] — 1 to 1,000
     * @param {string} [options.start] — `next_start` of the previous page
     * @returns {Promise<{history: object[], next_start: (string|null), has_more: boolean}>}
     */
    async getAccountHistory(account, options = {}) {
        const query = {
            account: this._holder(account),
            limit: Math.max(1, Math.min(1000, parseInt(options.limit, 10) || 500)),
        };
        const start = NFT_SAFE.cursor(options.start);
        if (start) query.start = start;

        const raw = await this._indexer().getNftHistory(query);
        const history = Array.isArray(raw?.history) ? raw.history.map(sanitizeNftEvent).filter(Boolean) : [];
        const next = NFT_SAFE.cursor(raw?.next_start);
        return { history, next_start: next, has_more: raw?.has_more === true && next !== null };
    }

    /**
     * What a card needs of minted posts, without reading the posts
     * themselves (a post carries its artwork): `title`, `category` — the
     * segment of its address, "" when it is not one —, `nsfw` as its author
     * labelled it, `width` and `height` of its artwork in pixels (0 when it
     * has none), so a layout is known before a single picture is, and `nft`,
     * the NFT with its market summary as getNft() answers it (null when the
     * post is not minted). One read per 100 posts
     * (pixamind_content.get_content_metadata).
     *
     * @param {Array<{author: string, permlink: string}>} posts
     * @returns {Promise<Array<object|null>>} one answer per post, in the order
     *          asked; null for a post the indexer does not know
     */
    async describe(posts) {
        const wanted = (Array.isArray(posts) ? posts : []).map((post) => this._post(post?.author, post?.permlink));
        const sanitizer = this.proxy.sanitizationPipeline?.sanitizer;
        if (!sanitizer) throw new PixaAPIError('The sanitizer is not ready', 'NOT_INITIALIZED');
        const reads = [];
        for (let i = 0; i < wanted.length; i += 100) {
            reads.push(this._indexer().getContentMetadataBatch(wanted.slice(i, i + 100).map((p) => [p.author, p.permlink])));
        }
        const rows = [];
        for (const batch of await Promise.all(reads)) rows.push(...(Array.isArray(batch) ? batch : []));
        return wanted.map(({ author, permlink }, i) => {
            const raw = rows[i];
            if (!raw || typeof raw !== 'object' || raw.author !== author || raw.permlink !== permlink) return null;
            const content = raw.content && typeof raw.content === 'object' ? raw.content : {};
            const image = content.image && typeof content.image === 'object' ? content.image : {};
            const sized = [image.width, image.height].every((n) => Number.isInteger(n) && n > 0 && n <= 65535);
            return {
                author,
                permlink,
                title: sanitizer.safeString(typeof raw.title === 'string' ? raw.title : '', 256),
                category: VALIDATORS.safe_category_segment(raw.category) || '',
                nsfw: content.nsfw === true
                    || (Array.isArray(content.tags) && content.tags.some((tag) => typeof tag === 'string' && tag.toLowerCase() === 'nsfw')),
                width: sized ? image.width : 0,
                height: sized ? image.height : 0,
                nft: sanitizeNft(raw.nft),
            };
        });
    }

    /**
     * The last block the indexer has processed, or null when it cannot be
     * read: pixamind's own `pixamind_api.get_info` (context.processed_block),
     * else the hivemind head state where a node routes that instead.
     * @returns {Promise<number|null>}
     * @private
     */
    async _indexerHead() {
        try {
            const info = await this._indexer().getInfo();
            const block = Number(info?.context?.processed_block);
            if (Number.isInteger(block) && block > 0) return block;
        } catch (_) { /* not pixamind, or not answering */ }
        try {
            const state = await this.proxy.transaction?.getHivemindHead?.();
            if (state && Number.isInteger(state.db_head_block) && state.db_head_block > 0) return state.db_head_block;
        } catch (_) { /* neither */ }
        return null;
    }

    /**
     * Resolve once the indexer has processed `blockNum` — the `block_num` an
     * action resolved with (`blockNum` of the nft_* events). After it
     * resolves with `indexed: true`, getNft(), listEditions(), getHistory()
     * and the posts' `nft_minted` reflect that action.
     *
     * (TransactionStatusAPI#awaitHivemindBlock asks `hive.db_head_state`,
     * which a pixamind node does not route; this asks the indexer itself.)
     *
     * @param {number} blockNum
     * @param {object} [options]
     * @param {number} [options.tries=12]
     * @param {number} [options.intervalMs=1000]
     * @returns {Promise<{indexed: boolean, head: (number|null), tries: number}>}
     *   `indexed` false with `head` null: the indexer's head cannot be read
     *   on this node — wait a block or two instead.
     */
    async awaitIndexed(blockNum, options = {}) {
        const { tries = 12, intervalMs = 1000 } = options;
        const target = Number(blockNum);
        if (!Number.isInteger(target) || target <= 0) return { indexed: false, head: null, tries: 0 };

        let head = null;
        let attempt = 0;
        for (; attempt < tries; attempt++) {
            head = await this._indexerHead();
            if (head === null) return { indexed: false, head: null, tries: attempt + 1 };
            if (head >= target) return { indexed: true, head, tries: attempt + 1 };
            if (attempt < tries - 1) await new Promise(resolve => setTimeout(resolve, intervalMs));
        }
        return { indexed: false, head, tries: attempt };
    }

    // ── Actions (active key) ────────────────────────────────────────────────

    /**
     * Mint a root post of `account` as an NFT.
     *
     * Checked here, because none of it can be undone — the fee is burned,
     * and editions, royalty and license are fixed for the life of the NFT:
     *   - `editions` 1 to 10,000, `royalty` 0 to 2500 basis points (25 %);
     *   - `license`: the full text of the terms, not empty, at most 72 KiB
     *     of UTF-8 (utils/nftLicense compiles it);
     *   - `fee`: `editions` times the fee per edition in force, exactly —
     *     read from the chain when left out.
     * NOT checked here: that the post exists, is a root post of the account
     * and is not minted yet, nor that the account holds the fee. The chain
     * refuses the mint otherwise, and nothing is paid; MintNftDialog reads
     * all of it before it enables the button.
     *
     * With `price`, the same transaction offers the reserve — every edition,
     * at that price each, the author receiving the whole price of each sale.
     * One transaction: either both are in the block or neither is.
     *
     * A minted post can no longer be edited or deleted.
     *
     * @param {object} params
     * @param {string} params.account  — the author (signs with the active key)
     * @param {string} params.permlink
     * @param {number} params.editions
     * @param {number} params.royalty  — basis points of each later sale
     * @param {string} params.license
     * @param {string} [params.fee]    — e.g. "5.000 PXS"
     * @param {string} [params.price]  — e.g. "12.000 PXS": offer every edition at once
     * @param {string|number} [params.expiration] — when that offer ends; never when left out
     */
    async mint(params = {}) {
        const { author: account, permlink } = this._post(params.account, params.permlink);
        const { editions, royalty, license } = params;

        if (!Number.isInteger(editions) || editions < 1 || editions > NFT_HF31_LIMITS.max_editions) {
            throw new PixaAPIError(`An NFT has 1 to ${NFT_HF31_LIMITS.max_editions} editions`, 'INVALID_PARAMS', { editions });
        }
        if (!Number.isInteger(royalty) || royalty < 0 || royalty > NFT_HF31_LIMITS.max_royalty) {
            throw new PixaAPIError(`An NFT royalty is 0 to ${NFT_HF31_LIMITS.max_royalty} basis points (25 %)`, 'INVALID_PARAMS', { royalty });
        }
        if (typeof license !== 'string' || license.trim() === '') {
            throw new PixaAPIError('An NFT is minted with the full text of its license', 'INVALID_PARAMS');
        }
        const licenseBytes = new TextEncoder().encode(license).length;
        if (licenseBytes > NFT_HF31_LIMITS.max_license_length) {
            throw new PixaAPIError(
                `An NFT license is at most ${NFT_HF31_LIMITS.max_license_length} bytes, this one is ${licenseBytes}`,
                'INVALID_PARAMS', { licenseBytes });
        }

        let fee = params.fee;
        if (fee === undefined || fee === null) {
            // Thousandths of a PXS, in integers: the fee per edition in force, times the editions.
            const perEdition = /^(\d{1,12})\.(\d{3}) /.exec((await this.getParams()).mint_fee_per_edition);
            const total = (BigInt(perEdition[1]) * 1000n + BigInt(perEdition[2])) * BigInt(editions);
            fee = `${total / 1000n}.${String(total % 1000n).padStart(3, '0')} ${CONFIG.ASSET_SUPRA[1]}`;
        }
        const SUPRA = CONFIG.ASSET_SUPRA;
        const parsedFee = typeof fee === 'string' ? /^(\d{1,12})\.(\d{3}) ([A-Z]{3,6})$/.exec(fee) : null;
        if (!parsedFee || (parsedFee[3] !== SUPRA[0] && parsedFee[3] !== SUPRA[1])) {
            throw new PixaAPIError(`The mint fee is in ${SUPRA[1]}, written like "5.000 ${SUPRA[1]}"`, 'INVALID_AMOUNT', { fee });
        }

        const actions = [[NFT_ACTION_TAG.nft_mint, {
            permlink, editions, royalty, license, fee: translateAssetToChain(fee),
        }]];
        let price = null;
        if (params.price !== undefined && params.price !== null && params.price !== '') {
            price = this._price(params.price);
            const offer = { author: account, permlink, edition: 0, price };
            const expiration = this._expiration(params.expiration);
            if (expiration) offer.expiration = expiration;
            actions.push([NFT_ACTION_TAG.nft_list, offer]);
        }

        const result = await this.proxy.broadcast.nft(account, actions);
        this._emit('nft_minted', { account, author: account, permlink, edition: 0, editions, royalty, fee, price }, result);
        if (price) this._emit('nft_listed', { account, author: account, permlink, edition: 0, price }, result);
        return result;
    }

    /**
     * Offer an edition at a fixed price in PXS, or change its offer. Only its
     * owner can; the edition stays theirs until someone buys it. `edition` 0
     * offers the creator's reserve: every edition still in it at that price
     * each, a buyer getting the lowest-numbered one. Without `expiration`
     * the offer never ends.
     *
     * @param {object} params — { account, author, permlink, edition, price, expiration? }
     */
    async list(params = {}) {
        const account = normalizeAccount(params.account);
        if (!account) throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        const { author, permlink } = this._post(params.author, params.permlink);
        const edition = this._edition(params.edition, { reserve: true });
        const price = this._price(params.price);
        const action = { author, permlink, edition, price };
        const expiration = this._expiration(params.expiration);
        if (expiration) action.expiration = expiration;

        const result = await this.proxy.broadcast.nft(account, [NFT_ACTION_TAG.nft_list, action]);
        this._emit('nft_listed', { account, author, permlink, edition, price }, result);
        return result;
    }

    /**
     * Withdraw the offer of an edition (`edition` 0: of the reserve). An
     * edition that never left its creator goes back to the reserve.
     * @param {object} params — { account, author, permlink, edition }
     */
    async unlist(params = {}) {
        const account = normalizeAccount(params.account);
        if (!account) throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        const { author, permlink } = this._post(params.author, params.permlink);
        const edition = this._edition(params.edition, { reserve: true });

        const result = await this.proxy.broadcast.nft(account, [NFT_ACTION_TAG.nft_unlist, { author, permlink, edition }]);
        this._emit('nft_unlisted', { account, author, permlink, edition }, result);
        return result;
    }

    /**
     * Buy an edition at its asking price (`edition` 0: the next edition of
     * the creator's reserve). `price` is required and has to equal the asking
     * price to the thousandth: the chain refuses the purchase otherwise, so a
     * buyer never pays a price changed after they agreed to one — read it
     * from getChainState() right before, and sign what was shown. The creator
     * receives the royalty unless they are the seller, the seller the rest.
     * The chain refuses a purchase of one's own edition.
     *
     * @param {object} params — { account, author, permlink, edition, price }
     */
    async buy(params = {}) {
        const account = normalizeAccount(params.account);
        if (!account) throw new PixaAPIError('Invalid account parameter', 'INVALID_ACCOUNT');
        const { author, permlink } = this._post(params.author, params.permlink);
        const edition = this._edition(params.edition, { reserve: true });
        const price = this._price(params.price);

        const result = await this.proxy.broadcast.nft(account, [NFT_ACTION_TAG.nft_buy, { author, permlink, edition, price }]);
        this._emit('nft_sold', { account, buyer: account, author, permlink, edition, price }, result);
        return result;
    }

    /**
     * Give an edition to another account: no payment, so no royalty. It ends
     * any offer of the edition and cannot be undone. Only the owner can, and
     * not to themselves. Giving it to `null` burns it — use burn().
     *
     * @param {object} params — { account, author, permlink, edition, to }
     */
    async transfer(params = {}) {
        const account = normalizeAccount(params.account);
        const to = normalizeAccount(params.to);
        if (!account || !to || VALIDATORS.safe_username_js(to) !== to) {
            throw new PixaAPIError('Invalid account parameters', 'INVALID_ACCOUNT', { to: params.to });
        }
        if (to === account) {
            throw new PixaAPIError('An edition cannot be given to the account that holds it', 'INVALID_PARAMS', { to });
        }
        const { author, permlink } = this._post(params.author, params.permlink);
        const edition = this._edition(params.edition);

        const result = await this.proxy.broadcast.nft(account, [NFT_ACTION_TAG.nft_transfer, { author, permlink, edition, to }]);
        this._emit(to === 'null' ? 'nft_burned' : 'nft_transferred', { account, from: account, to, author, permlink, edition }, result);
        return result;
    }

    /**
     * Burn an edition: give it to `null`, for good. It keeps its number and
     * still counts among the editions of its NFT.
     * @param {object} params — { account, author, permlink, edition }
     */
    async burn(params = {}) {
        return this.transfer({ ...params, to: 'null' });
    }
}

// ============================================
// Internal Managers
// ============================================

class PaginationManager {
    constructor() { this.cursors = new Map(); }
    setCursor(key, cursor) { this.cursors.set(key, cursor); }
    getCursor(key) { return this.cursors.get(key); }
    clearCursor(key) { this.cursors.delete(key); }
    clearAll() { this.cursors.clear(); }
}

// ============================================
// Sanitization Pipeline
// ============================================

/**
 * SanitizationPipeline - Processes raw blockchain entities through
 * the ContentSanitizer before they are returned to API consumers.
 * Nothing leaves this layer unsanitized.
 *
 * v4.4: This pipeline no longer feeds any persistent store. Each call
 * returns a freshly-sanitized entity that the API method returns
 * directly to its caller.
 */
class SanitizationPipeline {
    /**
     * @param {ContentSanitizer} sanitizer
     * @param {FormatterAPI} formatter
     */
    constructor(sanitizer, formatter) {
        this.sanitizer = sanitizer;
        this.formatter = formatter;
        // Bound once: safe_active_vote takes a username sanitizer, and
        // re-binding per sanitized post/comment is avoidable garbage.
        this._sanitizeUsername = sanitizer.sanitizeUsername.bind(sanitizer);
    }

    // ── ACCOUNT ─────────────────────────────────────────────────────────

    /**
     * Sanitize a raw account object for storage.
     * DANGEROUS FIELDS (`json_metadata`, `posting_json_metadata`) keep their
     * original names but store the WASM-parsed safe object — never the raw string.
     * All dates are integer millisecond timestamps (`new Date(ts)` ready).
     *
     * @param {object} raw - Raw account from blockchain RPC
     * @returns {object|null} Sanitized account ready for DB insertion
     */
    sanitizeAccount(raw) {
        if (!raw || !raw.name) return null;

        const name = this.sanitizer.sanitizeUsername(raw.name);
        if (!name) return null;

        // DANGEROUS: sanitize raw JSON strings through WASM, store sanitized strings only
        const rawPostingMeta = raw.posting_json_metadata || '{}';
        const rawJsonMeta    = raw.json_metadata || '{}';
        // The two are the same text for most accounts (the avatar and the cover
        // are data URIs, so tens of KB each): sanitize it once.
        const safePostingMetaStr = this.sanitizer.safeJson(rawPostingMeta);
        const safeJsonMetaStr    = rawJsonMeta === rawPostingMeta
            ? safePostingMetaStr
            : this.sanitizer.safeJson(rawJsonMeta);

        // Parse for field extraction only
        let postingMeta = {}, jsonMeta = {};
        try { postingMeta = JSON.parse(safePostingMetaStr); } catch (e) {}
        try { jsonMeta    = JSON.parse(safeJsonMetaStr); } catch (e) {}

        // Merge profile: posting_json_metadata takes priority
        // Guard: profile must be a plain object — strings/arrays produce garbage when spread
        const _sp = (o) => (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
        const profile = { ..._sp(jsonMeta.profile), ..._sp(postingMeta.profile) };

        // Profile fields are already sanitized by safeJson (HTML stripped, schemes checked)
        // display_name: also handle numeric values (e.g. profile.name === 0)
        const displayName  = typeof profile.name === 'string'
            ? (profile.name.trim() || null)?.slice(0, 64) ?? null
            : (typeof profile.name === 'number' && isFinite(profile.name))
                ? String(profile.name).slice(0, 64)
                : null;
        const about        = typeof profile.about    === 'string' ? profile.about.slice(0, 512) : null;
        const location     = typeof profile.location === 'string' ? profile.location.slice(0, 128) : null;
        const website      = typeof profile.website  === 'string' ? profile.website.slice(0, 256) : null;
        // safeJson already validated any data: URI here, but it lets a plaintext
        // http URL through — safeProfileImage is what rejects that, and it
        // re-runs the base64 validation as the second of the two layers.
        const profileImage = this.sanitizer.safeProfileImage(profile.profile_image);
        const coverImage   = this.sanitizer.safeProfileImage(profile.cover_image);

        const links = [];
        if (website)      links.push(website);
        if (profileImage) links.push(profileImage);
        if (coverImage)   links.push(coverImage);

        // Build entity FIELD BY FIELD — no { ...raw } spread.
        return {
            _entity_id:   name,
            _entity_type: 'account',
            _sanitized:   true,
            _stored_at:   Date.now(),

            // Enrichment
            _profile: { display_name: displayName, about, location, website, profile_image: profileImage, cover_image: coverImage },
            _links: links,

            // Identity
            name,
            id: VALIDATORS.safe_number(raw.id) ?? 0,

            // DANGEROUS fields — keep names, store sanitized JSON strings
            json_metadata:         safeJsonMetaStr,
            posting_json_metadata: safePostingMetaStr,

            // Authority objects (structured chain data, not user text)
            owner:   VALIDATORS.safe_authority(raw.owner),
            active:  VALIDATORS.safe_authority(raw.active),
            posting: VALIDATORS.safe_authority(raw.posting),

            // Reputation
            reputation:       VALIDATORS.safe_number(raw.reputation) ?? 0,
            reputation_score: this.formatter ? this.formatter.reputation(raw.reputation) : 25,

            // Balances (translate chain symbols → display symbols)
            balance:                  translateAssetFromChain(VALIDATORS.safe_asset(raw.balance) || '0.000 PIXA'),
            savings_balance:          translateAssetFromChain(VALIDATORS.safe_asset(raw.savings_balance) || '0.000 PIXA'),
            pxs_balance:              translateAssetFromChain(VALIDATORS.safe_asset(raw.pxs_balance) || '0.000 PXS'),
            savings_pxs_balance:      translateAssetFromChain(VALIDATORS.safe_asset(raw.savings_pxs_balance) || '0.000 PXS'),
            vesting_shares:           translateAssetFromChain(VALIDATORS.safe_asset(raw.vesting_shares) || '0.000000 PXP'),
            delegated_vesting_shares: translateAssetFromChain(VALIDATORS.safe_asset(raw.delegated_vesting_shares) || '0.000000 PXP'),
            received_vesting_shares:  translateAssetFromChain(VALIDATORS.safe_asset(raw.received_vesting_shares) || '0.000000 PXP'),
            vesting_withdraw_rate:    translateAssetFromChain(VALIDATORS.safe_asset(raw.vesting_withdraw_rate) || '0.000000 PXP'),
            reward_pixa_balance:      translateAssetFromChain(VALIDATORS.safe_asset(raw.reward_pixa_balance) || '0.000 PIXA'),
            reward_pxs_balance:       translateAssetFromChain(VALIDATORS.safe_asset(raw.reward_pxs_balance) || '0.000 PXS'),
            reward_vesting_balance:   translateAssetFromChain(VALIDATORS.safe_asset(raw.reward_vesting_balance) || '0.000000 PXP'),
            reward_vesting_pixa:      translateAssetFromChain(VALIDATORS.safe_asset(raw.reward_vesting_pixa) || '0.000 PIXA'),
            post_voting_power:        translateAssetFromChain(VALIDATORS.safe_asset(raw.post_voting_power) || '0.000000 PXP'),

            // Voting / mana
            voting_power:    VALIDATORS.safe_number(raw.voting_power) ?? 0,
            voting_manabar:  VALIDATORS.safe_manabar(raw.voting_manabar),
            downvote_manabar: VALIDATORS.safe_manabar(raw.downvote_manabar),
            can_vote:        VALIDATORS.safe_bool(raw.can_vote) ?? true,

            // Account-creation tokens (claim_account / create_claimed_account).
            // Plain integer counter from the chain; AddAccountDialog reads it
            // to decide whether an RC-based creation needs a fresh claim.
            pending_claimed_accounts: VALIDATORS.safe_number(
                typeof raw.pending_claimed_accounts === 'string'
                    ? Number(raw.pending_claimed_accounts)
                    : raw.pending_claimed_accounts
            ) ?? 0,

            // Activity counts
            post_count:          VALIDATORS.safe_number(raw.post_count) ?? 0,
            curation_rewards:    VALIDATORS.safe_number(raw.curation_rewards) ?? 0,
            posting_rewards:     VALIDATORS.safe_number(raw.posting_rewards) ?? 0,
            witnesses_voted_for: VALIDATORS.safe_number(raw.witnesses_voted_for) ?? 0,

            // Timestamps (integer ms — `new Date(ts)`)
            created:             VALIDATORS.safe_timestamp(raw.created),
            last_post:           VALIDATORS.safe_timestamp(raw.last_post),
            last_root_post:      VALIDATORS.safe_timestamp(raw.last_root_post),
            last_vote_time:      VALIDATORS.safe_timestamp(raw.last_vote_time),
            last_account_update: VALIDATORS.safe_timestamp(raw.last_account_update),
            last_owner_update:   VALIDATORS.safe_timestamp(raw.last_owner_update),

            // Power down
            next_vesting_withdrawal: VALIDATORS.safe_timestamp(raw.next_vesting_withdrawal),
            withdrawn:               VALIDATORS.safe_number(raw.withdrawn) ?? 0,
            to_withdraw:             VALIDATORS.safe_number(raw.to_withdraw) ?? 0,
            withdraw_routes:         VALIDATORS.safe_number(raw.withdraw_routes) ?? 0,

            // Savings
            savings_withdraw_requests: VALIDATORS.safe_number(raw.savings_withdraw_requests) ?? 0,

            // Governance
            witness_votes: Array.isArray(raw.witness_votes)
                ? raw.witness_votes.filter(w => typeof w === 'string' && w.length <= 16)
                : [],
            proxied_vsf_votes: Array.isArray(raw.proxied_vsf_votes)
                ? raw.proxied_vsf_votes.map(v => String(v))
                : [],

            // Keys / proxy / recovery
            memo_key:         VALIDATORS.safe_pubkey(raw.memo_key) || '',
            proxy:            raw.proxy ? (this.sanitizer.sanitizeUsername(raw.proxy) || '') : '',
            recovery_account: raw.recovery_account ? (this.sanitizer.sanitizeUsername(raw.recovery_account) || '') : '',
        };
    }

    // ── POST ────────────────────────────────────────────────────────────

    /**
     * Sanitize a raw post (root-level content, depth=0) for storage.
     * `body` stores sanitized HTML (raw markdown is discarded).
     * `json_metadata` keeps its name but stores the WASM-parsed safe object.
     * All dates are integer millisecond timestamps.
     *
     * @param {object} raw - Raw discussion/post from blockchain RPC
     * @param {object} [renderOptions]
     * @returns {object|null} Sanitized post ready for DB insertion
     */
    sanitizePost(raw, renderOptions = {}) {
        if (!raw || !raw.author || !raw.permlink) return null;

        const author   = this.sanitizer.sanitizeUsername(raw.author);
        const permlink = VALIDATORS.safe_permlink(raw.permlink);
        if (!author || !permlink) return null;

        const entityId = `${author}_${permlink}`;

        // DANGEROUS: json_metadata — sanitize through WASM, returns safe JSON string
        const safeMetaStr = this.sanitizer.safeJson(raw.json_metadata || '{}');
        let meta = {};
        try { meta = JSON.parse(safeMetaStr); } catch (e) {}

        // ── Cover / gradient image out of json_metadata ─────────────────
        // A blog post's cover is a base64 SVG built by GradientEditorDialog and
        // stored in json_metadata, so it is arbitrary attacker input on the way
        // back in — nothing stops someone publishing a post whose metadata was
        // hand-written rather than produced by the editor. safeJson has already
        // run the validator over it; this is the second layer, and the only one
        // that rejects a plaintext http URL.
        const metaImage = Array.isArray(meta.image) ? meta.image[0] : meta.image;
        const coverImage = this.sanitizer.safeProfileImage(metaImage);

        // ── Content type detection ──────────────────────────────────────
        let contentType = detectContentType(raw.body);

        // A pixel-art post IS its body: the whole artwork is one base64 data
        // URI in that field. renderPost validates it on the way through, but
        // that is invisible from here and a failure is indistinguishable from
        // an empty post. Check explicitly so an unsafe payload is demoted
        // rather than quietly rendering as a blank pixel-art card.
        let pixelArtVerdict = null;
        if (contentType === 'pixel_art') {
            pixelArtVerdict = this.sanitizer.inspectImageDataUri((raw.body || '').trim());
            if (!pixelArtVerdict.ok) contentType = 'blog';
        }

        let rendered, summary, descriptionHtml;

        if (contentType === 'pixel_art') {
            rendered = this.sanitizer.renderPost(raw.body || '', renderOptions);
            const rawDesc = typeof meta.description === 'string' ? meta.description : '';
            // The artwork's description — PostDialog's Details tab — may
            // show one image. A blog's short description (below) stays text.
            descriptionHtml = rawDesc
                ? this.sanitizer.renderDescription(rawDesc, POST_DESCRIPTION_RENDER)
                : '';
            summary = this.sanitizer.extractPlainText(rawDesc).slice(0, 500);
        } else {
            rendered = this.sanitizer.renderPost(raw.body || '', renderOptions);
            const rawDesc = typeof meta.description === 'string' ? meta.description : '';
            descriptionHtml = rawDesc
                ? this.sanitizer.renderDescription(rawDesc)
                : '';
            summary = this.sanitizer.extractPlainText(raw.body || '').slice(0, 500);
        }

        // Build entity FIELD BY FIELD — no { ...raw } spread.
        return {
            _entity_id:   entityId,
            _entity_type: 'post',
            _content_type: contentType,
            _sanitized:   true,
            _stored_at:   Date.now(),

            // Enrichment
            _images:           rendered.images || [],
            _links:            rendered.links || [],
            _cover_image:      coverImage,
            _image_rejected:   pixelArtVerdict && !pixelArtVerdict.ok ? pixelArtVerdict.reason : null,
            _summary:          summary,
            _description_html: descriptionHtml,
            _tags:             meta.tags || [],
            _word_count:       rendered.wordCount || 0,
            _app:              typeof meta.app === 'string' ? meta.app : '',

            // Identity
            id:              VALIDATORS.safe_number(raw.id) ?? 0,
            author,
            permlink,
            category:        this.sanitizer.safeString(raw.category || '', 64),
            parent_author:   '',
            parent_permlink: this.sanitizer.safeString(raw.parent_permlink || '', 256),

            // Content — body IS sanitized HTML
            title: this.sanitizer.safeString(raw.title || '', 256),
            body:  rendered.html || '',

            // DANGEROUS field — keeps name, stores sanitized JSON string
            json_metadata: safeMetaStr,

            // Timestamps (integer ms). v4.13.0: the time of the last edit is
            // `last_update` in a row of the chain's own API and `updated` in
            // one of the indexer's (bridge); equal to `created` on a post
            // that was never edited (utils/postHistory reads the two).
            created:     VALIDATORS.safe_timestamp(raw.created),
            last_update: VALIDATORS.safe_timestamp(raw.last_update ?? raw.updated),
            active:      VALIDATORS.safe_timestamp(raw.active),
            cashout_time: VALIDATORS.safe_timestamp(raw.cashout_time),
            last_payout: VALIDATORS.safe_timestamp(raw.last_payout),

            // Hierarchy
            depth:    VALIDATORS.safe_number(raw.depth) ?? 0,
            children: VALIDATORS.safe_number(raw.children) ?? 0,

            // Voting
            net_votes:  VALIDATORS.safe_number(raw.net_votes) ?? 0,
            net_rshares: VALIDATORS.safe_numeric_string(raw.net_rshares) || '0',
            author_reputation: this.formatter ? this.formatter.reputation(raw.author_reputation) : 25,

            // Active votes — array of validated objects
            active_votes: Array.isArray(raw.active_votes)
                ? raw.active_votes
                    .map(v => VALIDATORS.safe_active_vote(v, this._sanitizeUsername))
                    .filter(Boolean)
                : [],

            // Payouts (translate chain symbols → display symbols)
            total_payout_value:         translateAssetFromChain(VALIDATORS.safe_asset(raw.total_payout_value) || '0.000 PXS'),
            curator_payout_value:       translateAssetFromChain(VALIDATORS.safe_asset(raw.curator_payout_value) || '0.000 PXS'),
            pending_payout_value:       translateAssetFromChain(VALIDATORS.safe_asset(raw.pending_payout_value) || '0.000 PXS'),
            total_pending_payout_value: translateAssetFromChain(VALIDATORS.safe_asset(raw.total_pending_payout_value) || '0.000 PXS'),
            max_accepted_payout:        translateAssetFromChain(VALIDATORS.safe_asset(raw.max_accepted_payout) || '1000000.000 PXS'),
            promoted:                   translateAssetFromChain(VALIDATORS.safe_asset(raw.promoted) || '0.000 PXS'),
            percent_pxs:                VALIDATORS.safe_percent(raw.percent_pxs) ?? 10000,
            author_rewards:             VALIDATORS.safe_number(raw.author_rewards) ?? 0,

            // Flags
            allow_replies:          VALIDATORS.safe_bool(raw.allow_replies) ?? true,
            allow_votes:            VALIDATORS.safe_bool(raw.allow_votes) ?? true,
            allow_curation_rewards: VALIDATORS.safe_bool(raw.allow_curation_rewards) ?? true,

            // Beneficiaries
            beneficiaries: Array.isArray(raw.beneficiaries)
                ? raw.beneficiaries.map(VALIDATORS.safe_beneficiary).filter(Boolean)
                : [],

            // Navigation / root
            url:           VALIDATORS.safe_url_path(raw.url) || `/@${author}/${permlink}`,
            root_title:    this.sanitizer.safeString(raw.root_title || '', 256),
            root_author:   raw.root_author ? (this.sanitizer.sanitizeUsername(raw.root_author) || '') : '',
            root_permlink: VALIDATORS.safe_permlink(raw.root_permlink) || '',

            // Community & moderation (bridge-enriched fields)
            //
            // `category` already holds the community slug for in-community
            // posts, but we also mirror it under `community` because that's
            // what the bridge API calls it and what downstream code
            // (PaperCardMenuOption, Community.js) reads.
            community:       this.sanitizer.safeString(raw.community || '', 64),
            community_title: this.sanitizer.safeString(raw.community_title || '', 256),
            author_role:     VALIDATORS.safe_community_role(raw.author_role),
            author_title:    this.sanitizer.safeString(raw.author_title || '', 256),
            stats:           VALIDATORS.safe_stats(raw.stats),
            is_paidout:      VALIDATORS.safe_bool(raw.is_paidout) ?? false,
            blacklists:      Array.isArray(raw.blacklists)
                ? raw.blacklists
                    .map(b => this.sanitizer.sanitizeUsername(b))
                    .filter(Boolean)
                    .slice(0, 32)
                : [],
            reblogs:         VALIDATORS.safe_number(raw.reblogs) ?? 0,
            // v4.10.0: who reblogged the post, where the listing says so —
            // the followed accounts behind an entry of a feed
            // (get_discussions_by_feed), the blog's owner on a bridge blog
            // entry. Empty everywhere else, a condenser blog included: there
            // a reblog is an entry whose `author` is not the blog's account.
            // It was dropped here, so a reblog looked like any other post.
            reblogged_by:    Array.isArray(raw.reblogged_by)
                ? raw.reblogged_by
                    .map(b => this.sanitizer.sanitizeUsername(b))
                    .filter(Boolean)
                    .slice(0, 32)
                : [],
            post_id:         VALIDATORS.safe_number(raw.post_id) ?? 0,
            // v4.11.0: whether the post is minted as an NFT (hardfork 31).
            // Every post the indexer returns says so — bridge, condenser and
            // database builders alike; false from a node that predates it. A
            // minted post can no longer be edited or deleted.
            nft_minted:      VALIDATORS.safe_bool(raw.nft_minted) ?? false,
        };
    }

    // ── COMMENT ─────────────────────────────────────────────────────────

    /**
     * Sanitize a comment/reply (depth > 0) for storage.
     * Uses renderComment (stricter subset — no headings, tables, iframes).
     * Same field contract as sanitizePost (all dates = integer timestamps, etc.)
     *
     * @param {object} raw - Raw comment from blockchain RPC
     * @param {object} [renderOptions]
     * @returns {object|null} Sanitized comment ready for DB insertion
     */
    sanitizeComment(raw, renderOptions = {}) {
        if (!raw || !raw.author || !raw.permlink) return null;

        const author   = this.sanitizer.sanitizeUsername(raw.author);
        const permlink = VALIDATORS.safe_permlink(raw.permlink);
        if (!author || !permlink) return null;

        const entityId = `${author}_${permlink}`;

        // DANGEROUS: body
        const rendered = this.sanitizer.renderComment(raw.body || '', renderOptions);

        // DANGEROUS: json_metadata — sanitize through WASM, returns safe object
        const safeMetaStr = this.sanitizer.safeJson(raw.json_metadata || '{}');

        return {
            _entity_id:   entityId,
            _entity_type: 'comment',
            _sanitized:   true,
            _stored_at:   Date.now(),

            // Enrichment
            _images:     rendered.images || [],
            _links:      rendered.links || [],
            _word_count: rendered.wordCount || 0,

            // Identity
            id:              VALIDATORS.safe_number(raw.id) ?? 0,
            author,
            permlink,
            parent_author:   raw.parent_author ? (this.sanitizer.sanitizeUsername(raw.parent_author) || '') : '',
            parent_permlink: VALIDATORS.safe_permlink(raw.parent_permlink) || '',

            // Content — body IS sanitized HTML
            title: '',
            body:  rendered.html || '',

            // DANGEROUS field — keeps name, stores sanitized JSON string
            json_metadata: safeMetaStr,

            // Timestamps (integer ms); `updated` is the indexer's name for
            // `last_update`, as for a post.
            created:      VALIDATORS.safe_timestamp(raw.created),
            last_update:  VALIDATORS.safe_timestamp(raw.last_update ?? raw.updated),
            active:       VALIDATORS.safe_timestamp(raw.active),
            cashout_time: VALIDATORS.safe_timestamp(raw.cashout_time),
            last_payout:  VALIDATORS.safe_timestamp(raw.last_payout),

            // Hierarchy
            depth:    VALIDATORS.safe_number(raw.depth) ?? 1,
            children: VALIDATORS.safe_number(raw.children) ?? 0,

            // Voting
            net_votes:  VALIDATORS.safe_number(raw.net_votes) ?? 0,
            net_rshares: VALIDATORS.safe_numeric_string(raw.net_rshares) || '0',
            author_reputation: this.formatter ? this.formatter.reputation(raw.author_reputation) : 25,

            active_votes: Array.isArray(raw.active_votes)
                ? raw.active_votes
                    .map(v => VALIDATORS.safe_active_vote(v, this._sanitizeUsername))
                    .filter(Boolean)
                : [],

            // Payouts (translate chain symbols → display symbols)
            pending_payout_value:       translateAssetFromChain(VALIDATORS.safe_asset(raw.pending_payout_value) || '0.000 PXS'),
            total_payout_value:         translateAssetFromChain(VALIDATORS.safe_asset(raw.total_payout_value) || '0.000 PXS'),
            curator_payout_value:       translateAssetFromChain(VALIDATORS.safe_asset(raw.curator_payout_value) || '0.000 PXS'),
            total_pending_payout_value: translateAssetFromChain(VALIDATORS.safe_asset(raw.total_pending_payout_value) || '0.000 PXS'),
            // v4.9.1: a comment's payout settings, as posts carry them.
            max_accepted_payout:        translateAssetFromChain(VALIDATORS.safe_asset(raw.max_accepted_payout) || '1000000.000 PXS'),
            promoted:                   translateAssetFromChain(VALIDATORS.safe_asset(raw.promoted) || '0.000 PXS'),
            percent_pxs:                VALIDATORS.safe_percent(raw.percent_pxs) ?? 10000,
            author_rewards:             VALIDATORS.safe_number(raw.author_rewards) ?? 0,

            // Flags
            allow_replies:          VALIDATORS.safe_bool(raw.allow_replies) ?? true,
            allow_votes:            VALIDATORS.safe_bool(raw.allow_votes) ?? true,
            allow_curation_rewards: VALIDATORS.safe_bool(raw.allow_curation_rewards) ?? true,

            // Beneficiaries — v4.9.1: dropped here before, so a comment's
            // payout breakdown showed the author at 100 % although every
            // comment published from the app pays REWARD_BENEFICIARY (and
            // other front ends' comments theirs). Bridge and condenser
            // replies both carry the field.
            beneficiaries: Array.isArray(raw.beneficiaries)
                ? raw.beneficiaries.map(VALIDATORS.safe_beneficiary).filter(Boolean)
                : [],

            // Navigation / root
            url:           VALIDATORS.safe_url_path(raw.url) || `/@${author}/${permlink}`,
            root_title:    this.sanitizer.safeString(raw.root_title || '', 256),
            root_author:   raw.root_author ? (this.sanitizer.sanitizeUsername(raw.root_author) || '') : '',
            root_permlink: VALIDATORS.safe_permlink(raw.root_permlink) || '',

            // Community & moderation (bridge-enriched fields) — replies can
            // be muted/flagged too, so we preserve the same block as posts.
            community:       this.sanitizer.safeString(raw.community || '', 64),
            community_title: this.sanitizer.safeString(raw.community_title || '', 256),
            author_role:     VALIDATORS.safe_community_role(raw.author_role),
            author_title:    this.sanitizer.safeString(raw.author_title || '', 256),
            stats:           VALIDATORS.safe_stats(raw.stats),
            is_paidout:      VALIDATORS.safe_bool(raw.is_paidout) ?? false,
            blacklists:      Array.isArray(raw.blacklists)
                ? raw.blacklists
                    .map(b => this.sanitizer.sanitizeUsername(b))
                    .filter(Boolean)
                    .slice(0, 32)
                : [],
        };
    }

    // ── AUTO-DETECT ─────────────────────────────────────────────────────

    /**
     * Auto-detect entity type and sanitize accordingly.
     * @param {object} raw - Raw content from blockchain
     * @param {object} [renderOptions]
     * @returns {object|null}
     */
    sanitizeContent(raw, renderOptions = {}) {
        if (!raw) return null;
        const isPost = (!raw.parent_author || raw.parent_author === '') && (raw.depth === 0 || raw.depth === undefined);
        return isPost
            ? this.sanitizePost(raw, renderOptions)
            : this.sanitizeComment(raw, renderOptions);
    }

    // ── LISTS ───────────────────────────────────────────────────────────

    /**
     * Sanitize a listing, one row at a time, in slices short enough for the
     * page to stay responsive meanwhile (utils/time-slice). A row that throws
     * or sanitizes to nothing is skipped: one malformed post never costs the
     * reader the page.
     *
     * @param {Array<object>} rows - Raw rows of one RPC answer
     * @param {function(object): (object|null)} sanitize
     * @param {string} tag - The API the warning is logged for
     * @returns {Promise<Array<object>>}
     * @private
     */
    async _sanitizeList(rows, sanitize, tag) {
        const out = [];
        const pause = createSlicer();
        for (const raw of rows) {
            if (!raw) continue;
            try {
                const entity = sanitize(raw);
                if (entity) out.push(entity);
            } catch (e) {
                console.warn(`[${tag}] Failed to sanitize, skipping:`, raw.author || raw.name, raw.permlink || '', e.message || e);
            }
            const rest = pause();
            if (rest) await rest;
        }
        return out;
    }

    /** A listing of posts and/or comments; the posts come first. */
    async sanitizeContentList(rows, tag) {
        const entities = await this._sanitizeList(rows, (raw) => this.sanitizeContent(raw), tag);
        return [
            ...entities.filter((e) => e._entity_type === 'post'),
            ...entities.filter((e) => e._entity_type !== 'post'),
        ];
    }

    sanitizeCommentList(rows, tag) {
        return this._sanitizeList(rows, (raw) => this.sanitizeComment(raw), tag);
    }

    sanitizeAccountList(rows, tag) {
        return this._sanitizeList(rows, (raw) => this.sanitizeAccount(raw), tag);
    }
}


class ContentSanitizer {
    constructor() {
        this.ready = false;
        this._initPromise = null;

        /** @type {object} Default sanitize options (v0.2 SanitizeOptions) */
        this.defaultOptions = {
            internal_domains: ['pixagram.com'],
            max_body_length: 500000,
            // Bounds the extracted `images` index only — never the rendered
            // body. Was 0, back when the option capped the HTML itself, which
            // deleted every <img> from every post before it reached a
            // component. null = no bound, so `_images` is a complete index.
            max_image_count: null,
        };

        /**
         * Image proxy prefix override, mirrored into the sanitizer module.
         * null means "leave the sanitizer's own default in place" — which is
         * the deployed pixa-image-service worker, so proxying is already on
         * without any config. Set this only to point elsewhere or disable.
         * @type {string|null}
         */
        this.imageProxyBase = null;

        // Cached serialization of defaultOptions for the no-override hot path
        // (revalidated by field identity in _serializeOptions).
        this._defaultsCache = null;
    }

    /**
     * Serialize sanitize options for the WASM boundary.
     * The overwhelmingly common call has no per-call overrides — in that case
     * the spread + JSON.stringify of defaultOptions (paid once per rendered
     * entity at feed scale) is replaced by a cached string. The cache
     * revalidates on field identity, so setInternalDomains() (which replaces
     * the array reference) and any direct scalar mutation of defaultOptions
     * both invalidate it naturally.
     * @private
     */
    _serializeOptions(options) {
        for (const _k in options) {
            // Any own/enumerable override present → serialize the merge.
            return JSON.stringify({ ...this.defaultOptions, ...options });
        }
        const d = this.defaultOptions;
        let c = this._defaultsCache;
        if (!c || c.internal_domains !== d.internal_domains ||
            c.max_body_length !== d.max_body_length ||
            c.max_image_count !== d.max_image_count) {
            c = this._defaultsCache = {
                internal_domains: d.internal_domains,
                max_body_length: d.max_body_length,
                max_image_count: d.max_image_count,
                json: JSON.stringify(d),
            };
        }
        return c.json;
    }

    /**
     * Initialize the pixa-content WASM module
     * @returns {Promise<void>}
     */
    async initialize() {
        if (this.ready) return;
        if (this._initPromise) return this._initPromise;

        this._initPromise = (async () => {
            try {
                // pixaContentInit is the default export — no-op for JS sanitizer
                await pixaContentInit();
                this.ready = true;
                console.log('[ContentSanitizer] pixa-content JS engine initialized');
            } catch (e) {
                console.error('[ContentSanitizer] Failed to initialize pixa-content:', e);
                this.ready = false;
                throw e;
            }
        })();

        return this._initPromise;
    }

    /**
     * Update default internal domains (e.g. when config changes)
     * @param {string[]} domains
     */
    setInternalDomains(domains) {
        if (Array.isArray(domains)) {
            this.defaultOptions.internal_domains = domains;
        }
    }

    /**
     * Gate an image that came out of on-chain JSON metadata.
     *
     * Profile images, cover images and community avatars are all written by
     * whoever owns the account — there is no server in between, so the value
     * is arbitrary attacker input. Accepts only a fully validated base64 image
     * (magic bytes checked, SVG analysed, decompression bombs rejected) or a
     * plain https URL. Everything else becomes null and the caller renders a
     * placeholder.
     *
     * safeJson already routes data URIs through the same validator, so this is
     * the second of the two layers for base64 — but it is the ONLY layer that
     * rejects a plaintext http URL, which safeString lets through.
     *
     * @param {string} value
     * @returns {string|null}
     */
    safeProfileImage(value) {
        if (typeof value !== 'string' || !value) return null;
        if (!wasmSafeProfileImage) return null;   // fail closed, never raw
        try { return wasmSafeProfileImage(value); } catch { return null; }
    }

    /**
     * Full verdict on a base64 image data URI, including the failure reason.
     * @param {string} value
     * @returns {{ ok: boolean, reason?: string, mime?: string, width?: number, height?: number }}
     */
    inspectImageDataUri(value) {
        if (!wasmInspectImageDataUri) return { ok: false, reason: 'sanitizer-unavailable' };
        try { return wasmInspectImageDataUri(value); }
        catch (e) { return { ok: false, reason: 'inspect-threw' }; }
    }

    /**
     * Point every non-base64 <img> at the image proxy worker.
     *
     * Set on the sanitizer MODULE, not in defaultOptions, because the
     * component-side guard (safeHTML) has no api instance and must apply the
     * same rewrite. The rewrite is idempotent, so running it in both passes
     * cannot double-wrap a src.
     *
     * @param {string|null} base — full prefix, e.g. 'https://img.pixa.pics/?url='
     */
    setImageProxyBase(base) {
        this.imageProxyBase = (typeof base === 'string' && base) ? base : null;
        if (wasmSetImageProxyBase) wasmSetImageProxyBase(this.imageProxyBase);
    }

    /**
     * SECURITY PATCH (v3.5.2-patched): Fail-closed guard.
     * Throws instead of silently returning fallback values when WASM is not ready.
     * @param {string} methodName - Caller method name for error context
     * @throws {PixaAPIError} if WASM engine is not initialized
     */
    _requireReady(methodName) {
        if (!this.ready) {
            throw new PixaAPIError(
                `ContentSanitizer.${methodName}(): WASM engine not initialized — cannot sanitize safely`,
                'SANITIZER_NOT_READY'
            );
        }
    }

    /**
     * Render a post body through pixa-content WASM sanitizer
     * Returns sanitized HTML, extracted images, extracted links, and word count.
     *
     * @param {string} body - Raw post body (Markdown or HTML)
     * @param {object} [options] - Override render options
     * @returns {{ html: string, images: Array, links: Array, wordCount: number }}
     */
    renderPost(body, options = {}) {
        if (!body) return { html: '', images: [], links: [], wordCount: 0 };
        this._requireReady('renderPost');

        // SECURITY PATCH: No try/catch fallback — WASM errors must propagate
        const result = wasmSanitizePost(body, this._serializeOptions(options));

        return {
            html: result.html || '',
            images: result.images || [],
            links: result.links || [],
            wordCount: this._countWords(result.html || body),
        };
    }

    /**
     * Render a comment body (stricter subset — no headings, tables, iframes;
     * at most one image, `max_comment_images`).
     *
     * @param {string} body - Raw comment body
     * @param {object} [options] - Override render options
     * @returns {{ html: string, images: Array, links: Array, wordCount: number }}
     */
    renderComment(body, options = {}) {
        if (!body) return { html: '', images: [], links: [], wordCount: 0 };
        this._requireReady('renderComment');

        const result = wasmSanitizeComment(body, this._serializeOptions(options));

        return {
            html: result.html || '',
            images: result.images || [],
            links: result.links || [],
            wordCount: this._countWords(result.html || body),
        };
    }

    /**
     * Sanitize a description or any user-supplied text for safe innerHTML rendering.
     * Uses comment-tier (lists, blockquotes, code, links — no headings, tables).
     * Returns just the sanitized HTML string.
     *
     * Image-free unless the caller passes `max_comment_images` — a post's own
     * description does (POST_DESCRIPTION_RENDER, one image); community
     * descriptions, profile text and sanitizeDescription() don't.
     *
     * Use this for: json_metadata.description, profile about, or any text
     * that will be rendered via dangerouslySetInnerHTML in the frontend.
     *
     * @param {string} text - Raw text/HTML/markdown
     * @param {object} [options] - Override render options
     * @returns {string} Sanitized HTML safe for innerHTML
     */
    renderDescription(text, options = {}) {
        if (!text || typeof text !== 'string') return '';
        this._requireReady('renderDescription');

        const result = wasmSanitizeComment(text, this._serializeOptions({ max_comment_images: 0, ...options }));
        return result.html || '';
    }

    /**
     * Render a memo (bold, italic, @mentions, #hashtags only)
     * v0.2: New tier.
     * @param {string} body
     * @param {object} [options]
     * @returns {{ html: string }}
     */
    renderMemo(body, options = {}) {
        if (!body) return { html: '' };
        this._requireReady('renderMemo');

        return wasmSanitizeMemo(body, this._serializeOptions(options));
    }

    /**
     * Sanitize a JSON string — all keys validated, strings stripped.
     * Input: JSON string or object. Output: sanitized JS object.
     * WASM parses + sanitizes + returns a native object — no double parse.
     * Callers use the object directly; JSON.stringify() when storing.
     * @param {string|object} jsonStr
     * @returns {object} Sanitized JS object (empty object on failure)
     */
    safeJson(jsonStr) {
        if (!jsonStr) return '{}';
        this._requireReady('safeJson');
        // RPC clients may return json_metadata as a pre-parsed object OR a string.
        // WASM expects a string — stringify objects before passing through.
        let input = jsonStr;
        if (typeof input !== 'string') {
            try { input = JSON.stringify(input); } catch (e) { return '{}'; }
        }
        try {
            // wasmSafeJson returns a sanitized JSON string
            return wasmSafeJson(input) || '{}';
        } catch (e) {
            console.warn('[ContentSanitizer] safeJson failed:', e.message || e);
            return '{}';
        }
    }

    /**
     * Sanitize a single string value — strips HTML, rejects embedded JSON.
     * v0.2: New primitive.
     * @param {string} s
     * @param {number} [maxLen=10000]
     * @returns {string}
     */
    safeString(s, maxLen = 10000) {
        if (!s || typeof s !== 'string') return '';
        this._requireReady('safeString');
        return wasmSafeString(s, maxLen) || '';
    }

    /**
     * Extract clean plain text from body (strip all formatting)
     * @param {string} body
     * @returns {string}
     */
    extractPlainText(body) {
        if (!body) return '';
        this._requireReady('extractPlainText');
        return wasmExtractPlainText(body);
    }

    /**
     * TF-IDF extractive summarization
     * @param {string} body
     * @param {number} [sentenceCount=3]
     * @returns {{ summary: string, keywords: Array, sentences: Array }}
     */
    summarize(body, sentenceCount = 3) {
        if (!body) return { summary: '', keywords: [], sentences: [] };
        this._requireReady('summarize');
        return wasmSummarizeContent(body, sentenceCount);
    }

    /**
     * Validate and sanitize username (HIVE-compatible: 3-16 chars, a-z0-9.-)
     * @param {string} rawUsername
     * @returns {string} Sanitized username or '' if invalid
     */
    sanitizeUsername(rawUsername) {
        if (!rawUsername) return '';
        this._requireReady('sanitizeUsername');
        return wasmSanitizeUsername(rawUsername);
    }

    /**
     * Legacy compatibility: processBlogPost wraps renderPost
     * @param {string} body
     * @param {object} [options]
     * @returns {{ body: string, _images: Array, _links: Array, _word_count: number }}
     */
    processBlogPost(body, options = {}) {
        const result = this.renderPost(body, options);
        return {
            body: result.html,
            _images: result.images,
            _links: result.links,
            _word_count: result.wordCount,
        };
    }

    /**
     * Fallback processing when WASM is not available
     * @private
     */
    /**
     * Word count helper — single pass, allocation-free.
     * The old implementation allocated a full tag-stripped copy of the body
     * plus an array of every word just to take `.length` (per entity, with
     * bodies up to max_body_length). Semantics match the previous
     * `replace(/<[^>]*>/g, '').split(/\s+/)`: tag contents are skipped, text
     * glued across a removed tag ("foo<b>bar") stays one word, and the
     * whitespace set is exactly ECMAScript `\s`. (Sole divergence: a stray
     * unterminated `<` skips the remainder instead of counting it — malformed
     * input only, and the count is display-only.)
     * @private
     */
    _countWords(text) {
        let count = 0;
        let inTag = false;
        let inWord = false;
        for (let i = 0, n = text.length; i < n; i++) {
            const c = text.charCodeAt(i);
            if (inTag) {
                if (c === 62 /* > */) inTag = false;
                continue;
            }
            if (c === 60 /* < */) {
                // The old regex *removed* tags, so a word spanning a tag
                // boundary stays a single word: keep inWord as-is.
                inTag = true;
                continue;
            }
            if (
                c === 32 || (c >= 9 && c <= 13) ||           // space, \t \n \v \f \r
                (c >= 128 && (
                    c === 160 || c === 5760 ||               // NBSP, Ogham space
                    (c >= 8192 && c <= 8202) ||              // en/em/thin spaces
                    c === 8232 || c === 8233 ||              // LS, PS
                    c === 8239 || c === 8287 ||              // NNBSP, MMSP
                    c === 12288 || c === 65279               // ideographic space, BOM
                ))
            ) {
                inWord = false;
            } else if (!inWord) {
                inWord = true;
                count++;
            }
        }
        return count;
    }
}

class KeyManager {
    constructor(emitter, config) {
        this.emitter = emitter;
        this.config = config;
        this.sessionKeys = new Map();
        /** @type {number} Failed PIN attempt counter */
        this._pinAttempts = 0;
        /** @type {number} Timestamp of lockout start (0 = not locked) */
        this._pinLockoutUntil = 0;
        /** @type {Map<string, number>} v4.8: lockout end per account (in-memory mirror of pin_lockout) */
        this._pinLockoutByAccount = new Map();
        /** @type {Promise|null} Active PIN unlock promise (prevents double-dialog) */
        this._pendingPinUnlock = null;
        this.unencrypted = null;
        this.activeAccount = null;
        this.pinVerified = false;
        this.pinVerificationTime = 0;
        /** @private AES-GCM CryptoKey for in-memory key encryption (non-extractable, memory-only) */
        this._sessionCryptoKey = null;
        /** @private Bound cleanup handler for tab-close events */
        this._cleanupBound = null;
        /** @private Reference to the proxy's unlockWithPin for PIN re-verification */
        this._unlockWithPin = null;
        /** @type {SessionManager} Reference to SessionManager v2 (set by PixaProxyAPI) */
        this._sessionManager = null;
        /** @private LacertaDB reference for persistent lockout state */
        this._settingsDb = null;
        /** @private LacertaDB collection for PIN lockout persistence */
        this._pinLockoutStore = null;
    }

    /**
     * Wire the SessionManager reference. Called by PixaProxyAPI.initialize().
     * @param {SessionManager} sm
     */
    setSessionManager(sm) {
        this._sessionManager = sm;
    }

    setPinTimeout(timeout) {
        if (this.config) { this.config.PIN_TIMEOUT = timeout; }
    }

    /**
     * Reset the PIN verification timer. Called from all paths that verify
     * the PIN or accept a raw key — ensures keys stay in-memory for the
     * full PIN_TIMEOUT duration from this moment.
     */
    resetPinTimer() {
        this.pinVerified = true;
        this.pinVerificationTime = Date.now();
    }

    /**
     * @deprecated v6.3 — no-op. The LacertaDB vault (vaultMaster /
     * vaultIndividual collections) has had no writer since v6: setVault() had
     * no external caller, so every vault branch in this class was dead code
     * that stored WIF strings and could be resurrected by a single call. The
     * persistence layer is SessionManager (device-wrapped, optionally
     * PIN-sealed). Kept so old call sites don't throw.
     * @param {string} _account
     */
    async migrateKeysToVault(_account) {
        console.warn('[KeyManager] migrateKeysToVault() is a no-op since v6.3 — SessionManager owns persistence');
    }

    /**
     * Generate a random AES-GCM CryptoKey for encrypting session keys in memory.
     * The key is non-extractable and lives only in JS heap — it cannot be
     * serialized, persisted, or read from devtools. When the tab closes or the
     * PIN expires, it is destroyed and the encrypted blobs become unrecoverable.
     */
    /**
     * SECURITY (v4.3 — H3): Record a failed PIN attempt with persistent storage,
     * exponential backoff, and hard wipe limit.
     *
     * - Attempt counter + lockout state survive page reload (stored in LacertaDB)
     * - Lockout duration doubles after each consecutive lockout (exponential backoff)
     * - After PIN_WIPE_LIMIT total failed attempts, the sealed vault is destroyed
     *   entirely — forces re-login with actual private key
     *
     * v4.8 — per account. Each account's PIN seals its own blob, so attempts
     * are counted per account (`state:<account>` in pin_lockout), and the
     * wipe removes THAT account's session through SessionManager. It used to
     * clear the whole sessions collection — every logged-in account — while
     * leaving the in-memory session (and its cached sealed blob) in place,
     * so the right PIN still unlocked until the next reload.
     * The counters are read from IndexedDB, not LacertaDB's per-tab document
     * cache (_freshLockoutStore): through the cache each tab counted on its
     * own, so N open tabs allowed about N times the attempts, and a lockout
     * recorded in one tab was not enforced in the others.
     *
     * @param {string} [account] — defaults to the active account
     * @returns {Promise<{ locked: boolean, remainingSec: number, wiped: boolean }>}
     */
    async _recordFailedPinAttempt(account = null) {
        const MAX_PER_WINDOW = this.config.PIN_MAX_ATTEMPTS || 10;
        const BASE_LOCKOUT = this.config.PIN_LOCKOUT_MS || 300000;
        const WIPE_LIMIT = this.config.PIN_WIPE_LIMIT || 50;
        const acc = normalizeAccount(account) || this._sessionManager?.currentAccount || null;
        const docId = this._lockoutDocId(acc);

        // Load persistent state
        let state = { attempts: 0, totalAttempts: 0, consecutiveLockouts: 0, lockoutUntil: 0 };
        this._freshLockoutStore();
        if (this._pinLockoutStore) {
            try {
                const doc = await this._pinLockoutStore.get(docId);
                if (doc) state = { ...state, ...doc };
            } catch (_) {}
        }

        state.attempts++;
        state.totalAttempts++;

        // Also update in-memory for immediate checks (backward compat)
        this._pinAttempts = state.attempts;

        // Hard wipe limit: destroy this account's sealed session — forces a
        // re-login with the actual private key. If it was the active account,
        // the most recently used other logged-in account takes over
        // (account_switched { reason: 'wiped' }).
        if (state.totalAttempts >= WIPE_LIMIT) {
            const sm = this._sessionManager;
            if (acc && sm && typeof sm.removeSession === 'function') {
                try { await sm.removeSession(acc, { handover: true, reason: 'wiped' }); } catch (_) {}
            } else if (this._settingsDb) {
                // No SessionManager / account to target: the v6 behaviour.
                try {
                    const sessCol = await this._settingsDb.getCollection('sessions');
                    await sessCol.clear({ force: true });
                } catch (_) {}
            }
            this.forgetAccount(acc);
            // Pre-v6 PIN-sealed keys (collection no longer written): dead data
            // that the wipe always destroyed — keep doing so.
            if (this._settingsDb) {
                try {
                    const sealedCol = await this._settingsDb.getCollection('sealed_keys');
                    await sealedCol.clear({ force: true });
                } catch (_) { /* collection may not exist in v6 */ }
            }

            // Reset lockout state
            if (this._pinLockoutStore) {
                try { await this._pinLockoutStore.delete(docId); } catch (_) {}
            }
            if (acc) this._pinLockoutByAccount.delete(acc);
            this._pinAttempts = 0;
            this._pinLockoutUntil = 0;
            return { locked: true, remainingSec: 0, wiped: true };
        }

        // Window lockout: exponential backoff
        if (state.attempts >= MAX_PER_WINDOW) {
            state.consecutiveLockouts++;
            const multiplier = Math.min(Math.pow(2, state.consecutiveLockouts - 1), 64);
            const lockoutMs = BASE_LOCKOUT * multiplier;
            state.lockoutUntil = Date.now() + lockoutMs;
            state.attempts = 0; // Reset window counter; lockout timer takes over

            this._pinAttempts = 0;

            // Persist. v4.8: kept in memory only when the shared record could
            // not be written — the store is authoritative, and a copy here
            // would outlive a reset made in another tab (a new login).
            let saved = false;
            if (this._pinLockoutStore) {
                try { await this._pinLockoutStore.upsert(docId, state); saved = true; } catch (_) {}
            }
            if (!saved) {
                if (acc) this._pinLockoutByAccount.set(acc, state.lockoutUntil);
                else this._pinLockoutUntil = state.lockoutUntil;
            }

            return { locked: true, remainingSec: Math.ceil(lockoutMs / 1000), wiped: false };
        }

        // Persist updated counter
        if (this._pinLockoutStore) {
            try { await this._pinLockoutStore.upsert(docId, state); } catch (_) {}
        }

        // v4.8: how many more wrong PINs before the next lockout or the wipe,
        // whichever comes first (UnlockKeyDialog warns below 5; it read this
        // field, but nothing ever set it); `wipeNext`: that limit is the wipe
        // (the session is deleted: log in again with the key), not a wait.
        const untilLockout = MAX_PER_WINDOW - state.attempts;
        const untilWipe = WIPE_LIMIT - state.totalAttempts;
        const attemptsRemaining = Math.max(0, Math.min(untilLockout, untilWipe));
        return { locked: false, remainingSec: 0, wiped: false, attemptsRemaining, wipeNext: untilWipe <= untilLockout };
    }

    /**
     * SECURITY (v4.3 — H3): Check persistent lockout state.
     * Called at the start of unlockWithPin to enforce lockout across reloads.
     * v4.8: per account; a lockout recorded by an older build (the global
     * `state` document) still applies to every account until it ends.
     * @param {string} [account] — defaults to the active account
     * @returns {Promise<{ locked: boolean, remainingSec: number }>}
     */
    async _checkPinLockout(account = null) {
        const acc = normalizeAccount(account) || this._sessionManager?.currentAccount || null;
        const now = Date.now();
        const locked = (until) => ({ locked: true, remainingSec: Math.ceil((until - now) / 1000) });

        // In memory: only lockouts this tab could not write to the store.
        const mem = Math.max(this._pinLockoutUntil, acc ? (this._pinLockoutByAccount.get(acc) || 0) : 0);
        if (mem > now) return locked(mem);

        // Persistent state (survives reload, shared by every tab — v4.8:
        // read from IndexedDB every time, not from this tab's document cache,
        // which never saw a lockout another tab recorded; and not copied into
        // memory, where it would outlive a reset made in another tab).
        if (this._pinLockoutStore) {
            this._freshLockoutStore();
            const ids = acc ? [this._lockoutDocId(acc), 'state'] : ['state'];
            for (const id of ids) {
                try {
                    const doc = await this._pinLockoutStore.get(id);
                    if (doc?.lockoutUntil > now) return locked(doc.lockoutUntil);
                } catch (_) { /* no document */ }
            }
        }

        return { locked: false, remainingSec: 0 };
    }

    /** @private The pin_lockout counters are shared by every tab: read them from IndexedDB, not this tab's document cache. */
    _freshLockoutStore() {
        try { this._pinLockoutStore?.clearCache?.(); } catch (_) { /* no cache */ }
    }

    /** v4.8: a correct PIN clears that account's counters (and a legacy global record). */
    async _resetPinLockout(account = null) {
        const acc = normalizeAccount(account) || this._sessionManager?.currentAccount || null;
        this._pinAttempts = 0;
        this._pinLockoutUntil = 0;
        if (acc) this._pinLockoutByAccount.delete(acc);
        if (this._pinLockoutStore) {
            for (const id of acc ? [this._lockoutDocId(acc), 'state'] : ['state']) {
                try { await this._pinLockoutStore.delete(id); } catch (_) { /* none */ }
            }
        }
    }

    /** @private pin_lockout document id: per account since v4.8, `state` before. */
    _lockoutDocId(account) {
        return account ? `state:${account}` : 'state';
    }

    /**
     * v4.8: drop one account's cached keys (KeyManager holds the ACTIVE
     * account's keys only; a parked or logged-out account's entries go).
     * Cache ids are `${account}_${type}`; chain names cannot contain '_'.
     * @param {string} account
     */
    forgetAccount(account) {
        const acc = normalizeAccount(account);
        if (!acc) return;
        const prefix = acc + '_';
        for (const id of Array.from(this.sessionKeys.keys())) {
            if (id.startsWith(prefix)) this.sessionKeys.delete(id);
        }
        if (this.activeAccount === acc) this.activeAccount = null;
    }

    async _generateSessionCryptoKey() {
        // Destroy any existing key first
        this._destroySessionCrypto(false);

        this._sessionCryptoKey = await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            false, // non-extractable
            ['encrypt', 'decrypt']
        );

        // Register tab-close cleanup
        if (typeof globalThis !== 'undefined' && globalThis.addEventListener) {
            this._cleanupBound = () => this._destroySessionCrypto(true);
            globalThis.addEventListener('pagehide', this._cleanupBound);
            globalThis.addEventListener('beforeunload', this._cleanupBound);
        }
    }

    /**
     * Encrypt key material for in-memory storage.
     *
     * SECURITY (v4.4): Accepts Uint8Array (preferred) or string (legacy).
     * The input bytes are ZEROED after encryption — the encrypted blob
     * in sessionKeys is the only copy.
     *
     * No plaintext fallback: if the session CryptoKey is not available,
     * this method throws instead of silently storing plaintext. Callers
     * MUST ensure _generateSessionCryptoKey() has completed first.
     *
     * @param {Uint8Array|string} keyMaterial - Key bytes or WIF string
     * @returns {Promise<object>} Encrypted blob {_enc, iv, ct}
     */
    async _encryptForCache(keyMaterial) {
        if (!this._sessionCryptoKey) {
            throw new Error('[KeyManager] Cannot cache keys: session CryptoKey not initialized. Call _generateSessionCryptoKey() first.');
        }

        let plainBytes;
        if (keyMaterial instanceof Uint8Array) {
            plainBytes = keyMaterial;
        } else if (typeof keyMaterial === 'string') {
            // Legacy WIF string path — encode to bytes
            plainBytes = new TextEncoder().encode(keyMaterial);
        } else {
            throw new TypeError('[KeyManager] _encryptForCache: expected Uint8Array or string');
        }

        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            this._sessionCryptoKey,
            plainBytes
        );
        // Zero the plaintext bytes — the AES-GCM blob is now the only copy
        plainBytes.fill(0);
        return { _enc: true, iv, ct };
    }

    /**
     * Decrypt a cached key blob back to raw bytes.
     *
     * SECURITY (v4.4): Returns a fresh Uint8Array. The caller MUST zero
     * it after use, or wrap in YOLOBuffer.
     *
     * No plaintext string passthrough: legacy plaintext entries are rejected
     * (return null). This forces migration to encrypted storage.
     *
     * @param {object} blob - Encrypted blob {_enc, iv, ct}
     * @returns {Promise<Uint8Array|null>} Raw key bytes or null
     */
    async _decryptFromCacheAsBytes(blob) {
        if (!blob) return null;
        if (typeof blob === 'string') {
            // v6.3: no writer produces plaintext entries anymore
            // (_encryptForCache always encrypts), so this can only be an
            // injected value — refuse it instead of serving it.
            console.error('[KeyManager] Plaintext entry in sessionKeys refused');
            return null;
        }
        if (!blob._enc) return null;
        if (!this._sessionCryptoKey) return null; // CryptoKey destroyed
        try {
            const plainBuf = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: blob.iv },
                this._sessionCryptoKey,
                blob.ct
            );
            return new Uint8Array(plainBuf);
        } catch (e) {
            return null; // decryption failed — key was likely destroyed
        }
    }

    /**
     * Decrypt a cached key blob back to a WIF string.
     *
     * LEGACY wrapper around _decryptFromCacheAsBytes. Prefer the bytes
     * variant for new code to avoid creating immutable WIF strings.
     *
     * @param {object|string} blob - Encrypted blob or legacy plaintext string
     * @returns {Promise<string|null>} Decrypted WIF string or null
     */
    async _decryptFromCache(blob) {
        if (!blob) return null;
        const bytes = await this._decryptFromCacheAsBytes(blob);   // v6.3: no plaintext passthrough
        if (!bytes) return null;
        const str = new TextDecoder().decode(bytes);
        bytes.fill(0); // Zero the byte copy — only the string survives
        return str;
    }

    /**
     * Destroy the session CryptoKey and wipe all encrypted cached keys.
     * Called on PIN expiry, tab close, and explicit lock.
     * @param {boolean} clearKeys - Whether to also clear the sessionKeys Map
     */
    _destroySessionCrypto(clearKeys = true) {
        this._sessionCryptoKey = null;
        if (clearKeys) {
            this.sessionKeys.clear();
            this.pinVerified = false;
            this.pinVerificationTime = 0;
        }
        if (this._cleanupBound && typeof globalThis !== 'undefined' && globalThis.removeEventListener) {
            globalThis.removeEventListener('pagehide', this._cleanupBound);
            globalThis.removeEventListener('beforeunload', this._cleanupBound);
            this._cleanupBound = null;
        }
    }

    async setDependencies(settingsDb) {
        this._settingsDb = settingsDb;
        // ensureCollection() is synchronous — registers the handle without IDB overhead.
        // The collection lazy-inits on first actual get/add/update operation.
        this.unencrypted = settingsDb.ensureCollection('unencrypted_keys');

        // SECURITY (v4.3 — H3): Persistent PIN lockout storage.
        // Survives page reload so attackers cannot reset the counter.
        this._pinLockoutStore = settingsDb.ensureCollection('pin_lockout');
    }

    /** @deprecated v6.3 — no-op; see migrateKeysToVault(). */
    async setVault(_vaultDb) {
        console.warn('[KeyManager] setVault() is a no-op since v6.3 — SessionManager owns persistence');
    }

    /**
     * @deprecated v6.3 — delegates to PixaProxyAPI.unlockWithPin (lockout,
     * Argon2 check, key sync). The old body marked the PIN as verified
     * WITHOUT checking anything.
     * @param {string} pin
     * @returns {Promise<boolean>}
     */
    async unlockVault(pin) {
        if (typeof this._unlockWithPin !== 'function') return false;
        try {
            const r = await this._unlockWithPin(pin, {});
            return !!(r && r.success);
        } catch (e) {
            this.pinVerified = false;
            this.pinVerificationTime = 0;
            throw Object.assign(new Error("Invalid PIN or Vault Error"),
                { errorKey: 'components.pixaproxyapi.invalid_pin_or_vault_error' });
        }
    }

    async lock() {
        this._destroySessionCrypto(true);
    }

    isPINValid() {
        // FIX (v4.2 — Bug A safety net): If the session is NOT in PIN mode,
        // there is no PIN timeout to enforce. Return true so that callers
        // (requestKey, hasKey, getKeyIfAvailable) never enter the
        // "PIN expired → _destroySessionCrypto" path. In persist/ephemeral
        // mode, keys are legitimately cached and should stay alive
        // indefinitely — no PIN countdown should ever nuke them.
        if (this._sessionManager) {
            if (this._sessionManager.currentMode !== 'pin') return true;
            // v6.3: in PIN mode SessionManager owns PIN validity — it enforces
            // a wall-clock deadline (setTimeout pauses across sleep). This
            // class kept a second clock that could disagree with it, and the
            // signing path read whichever cache answered first.
            if (this._sessionManager.isLocked) {
                this._destroySessionCrypto(true);
                return false;
            }
            return true;
        }

        // Standalone (no SessionManager wired): passive timestamp timer.
        if (!this.pinVerified || this.pinVerificationTime <= 0) return false;
        const timeout = this.config.PIN_TIMEOUT || 30 * 60 * 1000;   // aligned with SessionManager's default
        if ((Date.now() - this.pinVerificationTime) >= timeout) {
            // PIN expired — destroy CryptoKey and wipe all cached keys
            this._destroySessionCrypto(true);
            return false;
        }
        return true;
    }

    async cacheKeys(account, keys) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return;

        // Ensure CryptoKey is ready before caching anything
        // SECURITY (v4.4): No plaintext fallback — _encryptForCache throws without CryptoKey
        if (!this._sessionCryptoKey) {
            await this._generateSessionCryptoKey();
        }

        for (const [type, key] of Object.entries(keys)) {
            if (!key) continue;
            // _encryptForCache accepts both Uint8Array and string,
            // and zeroes the input bytes after encryption
            const stored = await this._encryptForCache(key);
            this.sessionKeys.set(`${normalizedAccount}_${type}`, stored);
        }
    }

    /**
     * Request a key as a YOLOBuffer (preferred API for signing operations).
     *
     * Returns a one-shot self-zeroing buffer containing the raw key bytes.
     * The caller MUST consume via .bytes or YOLOBuffer.use() and zero
     * the result after signing.
     *
     * SECURITY (v4.4): This is the primary key-access API. Use this instead
     * of requestKey() for all broadcast/signing paths to avoid creating
     * immutable WIF strings in the GC heap.
     *
     * @param {string} account
     * @param {string} type - 'posting' | 'active' | 'owner' | 'memo'
     * @returns {Promise<YOLOBuffer>} One-shot buffer with raw key bytes
     */
    async requestKeyBuffer(account, type) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new KeyNotFoundError(account, type);

        // ── v6.3: SessionManager is the source of truth for the current
        // account (its lock/expiry state is authoritative). Our encrypted
        // cache serves other accounts and legacy flows.
        const sm = this._sessionManager;
        if (sm && sm.currentAccount === normalizedAccount && sm.hasKeysInMemory) {
            try { return sm.getKeyAsYOLO(type); } catch (_) { /* KEY_NOT_FOUND etc. — fall through */ }
        }

        // ── Fast path: try session cache directly as bytes ──
        const sessionEntry = this.sessionKeys.get(`${normalizedAccount}_${type}`);
        if (sessionEntry) {
            if (this.pinVerificationTime > 0 && !this.isPINValid()) {
                // isPINValid() auto-destroys; fall through
            } else {
                const bytes = await this._decryptFromCacheAsBytes(sessionEntry);
                if (bytes) return new YOLOBuffer(bytes);
                this.sessionKeys.delete(`${normalizedAccount}_${type}`);
            }
        }

        // ── Slow path: delegate to requestKey (vault/PIN/event flows) ──
        // requestKey returns a WIF string — wrap in YOLOBuffer immediately.
        // The string can't be zeroed, but the YOLOBuffer gives the caller
        // a zeroable byte copy. Future work: make vault paths bytes-native.
        const wifString = await this.requestKey(account, type);
        return YOLOBuffer.fromString(wifString);
    }

    /**
     * Request a key as a WIF string.
     *
     * LEGACY API — prefer requestKeyBuffer() for signing operations.
     * This method returns an immutable JS string that cannot be zeroed.
     *
     * @param {string} account
     * @param {string} type - 'posting' | 'active' | 'owner' | 'memo'
     * @returns {Promise<string>} WIF private key string
     */
    async requestKey(account, type) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw new KeyNotFoundError(account, type);

        // v6.3: SessionManager first for the current account (see requestKeyBuffer).
        const sm = this._sessionManager;
        if (sm && sm.currentAccount === normalizedAccount && sm.hasKeysInMemory) {
            try {
                const bytes = sm.getKey(type);
                try { return new TextDecoder().decode(bytes); } finally { bytes.fill(0); }
            } catch (_) { /* fall through */ }
        }

        const sessionEntry = this.sessionKeys.get(`${normalizedAccount}_${type}`);
        if (sessionEntry) {
            // If PIN was used but has expired, destroy crypto and deny
            if (this.pinVerificationTime > 0 && !this.isPINValid()) {
                // isPINValid() auto-destroys; fall through to vault/PIN check
            } else {
                const decrypted = await this._decryptFromCache(sessionEntry);
                if (decrypted) return decrypted;
                // Decryption failed (CryptoKey gone) — clear stale entry
                this.sessionKeys.delete(`${normalizedAccount}_${type}`);
            }
        }

        // If the session is PIN-protected and locked, request a PIN unlock
        // instead of asking for the raw private key.
        // v4.8: only for the ACTIVE account — the PIN callback unlocks the
        // active session, so a prompt raised for another account (an offline
        // broadcast queued before a switch) used to unlock the active account
        // and cache its keys under the other account's name. Any other account
        // goes to key_required below.
        const hasPinVault = !!(this._sessionManager
            && this._sessionManager.currentAccount === normalizedAccount
            && this._sessionManager.currentMode === 'pin');
        if (hasPinVault && !this.isPINValid()) {
            // SECURITY FIX (v3.5.2): Queue concurrent PIN requests to prevent
            // double-dialog. If a PIN prompt is already active, wait for it.
            if (this._pendingPinUnlock) {
                try {
                    await this._pendingPinUnlock;
                    // PIN was unlocked by the other request — retry key fetch
                    const cachedEntry = this.sessionKeys.get(`${normalizedAccount}_${type}`);
                    if (cachedEntry) {
                        const decrypted = await this._decryptFromCache(cachedEntry);
                        if (decrypted) return decrypted;
                    }
                } catch (e) {
                    // Previous unlock failed — fall through to show our own dialog
                }
            }

            const pinPromise = new Promise((resolve, reject) => {
                const timeout = setTimeout(() => {
                    reject(new KeyNotFoundError(normalizedAccount, type));
                }, 120000); // 2 minutes to allow retries

                const emitData = {
                    account: normalizedAccount,
                    type,
                    reason: `PIN required for ${type} operation`,
                    // Translation key of `reason` (which stays English), for the UI.
                    reasonKey: 'components.pixaproxyapi.pin_required_for_operation',
                    reasonVars: { type },
                    callback: null, // pinCallback — set below
                    keyCallback: null // keyCallback — set below (Enter Key path)
                };

                // PIN callback: UI provides the PIN, we verify + unlock + retry key fetch.
                // On wrong PIN: throws so UI shows "Incorrect PIN"; dialog stays open for retry.
                // On correct PIN: resolves the outer Promise with the decrypted key.
                // On hard failure: rejects the outer Promise.
                const pinCallback = async (pin) => {
                    if (!this._unlockWithPin) {
                        clearTimeout(timeout);
                        reject(Object.assign(new Error('PIN unlock not available'),
                            { errorKey: 'components.pixaproxyapi.pin_unlock_not_available' }));
                        return;
                    }

                    const unlockResult = await this._unlockWithPin(pin, {
                        account: normalizedAccount,
                        keyType: type
                    });

                    if (!unlockResult.success) {
                        // Wrong PIN — throw so the UI handler's catch shows "Incorrect PIN"
                        // snackbar. The dialog stays open and the user can retry.
                        throw Object.assign(new Error(unlockResult.error || 'Incorrect PIN'), {
                            errorKey: unlockResult.errorKey || 'components.pixa_wallet_keys_dialog.pin_incorrect',
                            errorVars: unlockResult.errorKey ? unlockResult.errorVars : undefined,
                        });
                    }

                    // PIN verified and keys loaded — clear the timeout
                    clearTimeout(timeout);

                    // Read the key from cache (unlockWithPin should have loaded it)
                    const cachedEntry = this.sessionKeys.get(`${normalizedAccount}_${type}`);
                    if (cachedEntry) {
                        const decrypted = await this._decryptFromCache(cachedEntry);
                        if (decrypted) {
                            resolve(decrypted);
                            return;
                        }
                    }

                    // PIN was correct but key not found — hard failure
                    reject(new KeyNotFoundError(normalizedAccount, type));
                };

                // Key callback: UI provides a raw private key directly.
                // UnlockKeyDialog already validates, caches (encrypted), and
                // resets the PIN timer before invoking this callback.
                // We just need to resolve the pending requestKey Promise.
                const keyCallback = async (key) => {
                    clearTimeout(timeout);
                    // Ensure session crypto + PIN state is set (defense in depth)
                    if (!this._sessionCryptoKey) {
                        await this._generateSessionCryptoKey();
                    }
                    this.resetPinTimer();
                    resolve(key);
                };

                emitData.callback = pinCallback;
                emitData.keyCallback = keyCallback;
                this.emitter.emit('pin_required', emitData);
            });

            this._pendingPinUnlock = pinPromise;
            pinPromise.finally(() => { this._pendingPinUnlock = null; });
            return pinPromise;
        }

        return new Promise((resolve, reject) => {
            const eventName = `key_request_${normalizedAccount}_${type}`;
            const timeout = setTimeout(() => {
                this.emitter.removeListener(eventName, keyResponseHandler);
                reject(new KeyNotFoundError(normalizedAccount, type));
            }, 60000);

            // Create a callback that UI can use to provide the key
            const callback = async (key, shouldStore = false, isMaster = false) => {
                clearTimeout(timeout);
                try {
                    if (isMaster) {
                        const derivedKeys = await this.addAccountWithMasterKey(normalizedAccount, key, { storeInVault: shouldStore });
                        resolve(derivedKeys[type]);
                    } else {
                        await this.addIndividualKey(normalizedAccount, type, key, { storeInVault: shouldStore });
                        resolve(key);
                    }
                } catch (e) {
                    reject(e);
                }
            };

            this.emitter.emit('key_required', { account: normalizedAccount, type, callback });

            // Also listen for the legacy event-based response
            const keyResponseHandler = async (keyInput) => {
                clearTimeout(timeout);
                try {
                    if (typeof keyInput === 'object' && keyInput.masterPassword) {
                        const derivedKeys = await this.addAccountWithMasterKey(normalizedAccount, keyInput.masterPassword, { storeInVault: keyInput.save });
                        resolve(derivedKeys[type]);
                    } else {
                        const keyValue = typeof keyInput === 'object' ? keyInput.key : keyInput;
                        const shouldSave = typeof keyInput === 'object' ? keyInput.save : false;
                        await this.addIndividualKey(normalizedAccount, type, keyValue, { storeInVault: shouldSave });
                        resolve(keyValue);
                    }
                } catch(e) { reject(e); }
            };
            this.emitter.once(eventName, keyResponseHandler);
        });
    }

    async addAccountWithMasterKey(account, masterPassword, options = {}) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw Object.assign(new Error('Invalid account'), { errorKey: 'components.pixaproxyapi.invalid_account' });

        // SECURITY (v4.3 — C2): Owner key is the root credential — it can
        // change all other keys, transfer account ownership, and is
        // irrecoverable if stolen. Never derive or cache it unless explicitly
        // requested (e.g. for account recovery or authority update operations).
        //
        // Default derivation: posting + active + memo (sufficient for all
        // normal operations: voting, posting, transfers, memo encryption).
        const defaultTypes = ['posting', 'active', 'memo'];
        const allTypes = options.includeOwner ? [...defaultTypes, 'owner'] : defaultTypes;
        // v4.8.1: with validateCredentials' matchedTypes, only the roles whose
        // derived key is still the account's. The option was passed by every
        // login and ignored: a role whose key was changed on chain was cached
        // anyway, so its operations signed with a key the chain rejects
        // ("missing authority") instead of asking for the right one.
        const types = Array.isArray(options.matchedTypes)
            ? allTypes.filter((type) => options.matchedTypes.includes(type))
            : allTypes;

        const derivedKeys = {};
        for (const type of types) {
            const pk = PrivateKey.fromLogin(normalizedAccount, masterPassword, type);
            derivedKeys[type] = pk.toString();   // WIF strings: unavoidable at login (createSession consumes them)
            zeroPrivateKey(pk);
        }

        await this.cacheKeys(normalizedAccount, derivedKeys);

        // Persistence is SessionManager's job (createSession → device-wrap /
        // PIN-seal). Here the keys live only in the AES-GCM in-memory cache.
        return derivedKeys;
    }

    async addIndividualKey(account, type, key, options = {}) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) throw Object.assign(new Error('Invalid account'), { errorKey: 'components.pixaproxyapi.invalid_account' });

        // Ensure CryptoKey is ready (v4.4: no plaintext fallback)
        if (!this._sessionCryptoKey) {
            await this._generateSessionCryptoKey();
        }

        const stored = await this._encryptForCache(key);
        this.sessionKeys.set(`${normalizedAccount}_${type}`, stored);
        // Persistence is SessionManager's job (createSession). In-memory only here.
    }

    /**
     * MIGRATION (v4.4): Load keys from the legacy unencrypted_keys collection.
     *
     * Keys are loaded into the in-memory cache (encrypted via AES-GCM CryptoKey),
     * then the plaintext documents are DELETED from IndexedDB. This method
     * exists for backward compatibility with v4.3 sessions and will be
     * removed in v4.5.
     *
     * @param {string} account
     * @returns {Promise<boolean>} Whether any keys were found and migrated
     * @deprecated Kept only to purge v4.3-era plaintext documents; the
     *   LacertaDB-vault branches it used to have were dead code (v6.3).
     */
    async loadUnencryptedKeys(account) {
        if (!this.unencrypted) return false;
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return false;

        let foundAny = false;
        const docsToDelete = [];

        // Master keys
        try {
            const data = await this.unencrypted.get(normalizedAccount);
            if (data && data.derived_keys) {
                await this.cacheKeys(normalizedAccount, data.derived_keys);
                foundAny = true;
                docsToDelete.push(normalizedAccount);
            }
        } catch(e) {}

        // Individual keys
        const types = ['posting', 'active', 'owner', 'memo'];
        for (const type of types) {
            try {
                const id = `${normalizedAccount}_${type}`;
                const data = await this.unencrypted.get(id);
                if (data && data.key) {
                    const stored = await this._encryptForCache(data.key);
                    this.sessionKeys.set(id, stored);
                    foundAny = true;
                    docsToDelete.push(id);
                }
            } catch(e) {}
        }

        // SECURITY (v4.4): Delete plaintext documents after migration.
        // This is the key change — we never leave plaintext keys in IndexedDB.
        for (const docId of docsToDelete) {
            try {
                await this.unencrypted.delete(docId);
                console.debug(`[KeyManager] Deleted plaintext key document: ${docId}`);
            } catch (_) {}
        }

        if (foundAny) {
            console.info('[KeyManager] Legacy unencrypted keys migrated and purged');
        }

        return foundAny;
    }

    async clearAllSessions(clearStorage = false) {
        this._destroySessionCrypto(true);
        this.activeAccount = null;

        if (clearStorage && this.unencrypted) {
            try {
                await this.unencrypted.clear({ force: true });
            } catch (e) {}
        }
    }

    hasKey(account, type) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return false;
        // Trigger auto-cleanup if PIN expired (isPINValid auto-destroys)
        if (this.pinVerificationTime > 0 && !this.isPINValid()) {
            return false;
        }
        return this.sessionKeys.has(`${normalizedAccount}_${type}`);
    }

    /**
     * @removed v3.5.2 — Returned plaintext keys for quickLogin sessions.
     * Use requestKey() (async) which properly decrypts in-memory encrypted keys.
     */
    getKeySync(_account, _type) {
        return null;
    }

    /**
     * Silently retrieve a key if it is already available in session cache or
     * unlocked vault. NEVER triggers PIN dialog or key-entry events.
     * Returns null if the key is not currently accessible.
     *
     * @param {string} account
     * @param {string} type - 'posting' | 'active' | 'owner' | 'memo'
     * @returns {Promise<string|null>} The private key WIF string or null
     */
    async getKeyIfAvailable(account, type) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return null;

        // v6.3: SessionManager first for the current account (see requestKeyBuffer).
        const sm = this._sessionManager;
        if (sm && sm.currentAccount === normalizedAccount && sm.hasKeysInMemory) {
            try {
                const bytes = sm.getKey(type);
                try { return new TextDecoder().decode(bytes); } finally { bytes.fill(0); }
            } catch (_) { /* fall through */ }
        }

        // Check PIN expiry
        if (this.pinVerificationTime > 0 && !this.isPINValid()) {
            return null;
        }

        // 1. Try session cache
        const sessionEntry = this.sessionKeys.get(`${normalizedAccount}_${type}`);
        if (sessionEntry) {
            const decrypted = await this._decryptFromCache(sessionEntry);
            if (decrypted) return decrypted;
            // Decryption failed (CryptoKey gone) — clear stale entry
            this.sessionKeys.delete(`${normalizedAccount}_${type}`);
        }

        // Key not available — return null, do NOT prompt
        return null;
    }

    /**
     * Silently retrieve a key as a YOLOBuffer if available.
     * NEVER triggers PIN dialog or key-entry events.
     *
     * @param {string} account
     * @param {string} type - 'posting' | 'active' | 'owner' | 'memo'
     * @returns {Promise<YOLOBuffer|null>} YOLOBuffer with key bytes, or null
     */
    async getKeyIfAvailableAsBuffer(account, type) {
        const normalizedAccount = normalizeAccount(account);
        if (!normalizedAccount) return null;

        // v6.3: SessionManager first for the current account (see requestKeyBuffer).
        const sm = this._sessionManager;
        if (sm && sm.currentAccount === normalizedAccount && sm.hasKeysInMemory) {
            try { return sm.getKeyAsYOLO(type); } catch (_) { /* fall through */ }
        }

        if (this.pinVerificationTime > 0 && !this.isPINValid()) {
            return null;
        }

        const sessionEntry = this.sessionKeys.get(`${normalizedAccount}_${type}`);
        if (sessionEntry) {
            const bytes = await this._decryptFromCacheAsBytes(sessionEntry);
            if (bytes) return new YOLOBuffer(bytes);
            this.sessionKeys.delete(`${normalizedAccount}_${type}`);
        }

        return null;
    }

    setActiveAccount(acc) {
        this.activeAccount = normalizeAccount(acc);
    }

    getActiveAccount() {
        return this.activeAccount;
    }
}

// SessionManager → see ./session-manager.js

// ============================================
// Exports
// ============================================

// Error classes + session (re-exported from ./session-manager.js)
export {
    CONFIG,
    KeyNotFoundError,
    VaultNotInitializedError,
    SessionExpiredError,
    SessionNotFoundError,
    PinRequiredError,
    SessionManager,
    SessionMode,
    YOLOBuffer,
    VOTE_OUTCOME,
};

// Re-export dpixa utilities for convenience
export {
    PrivateKey,
    PublicKey,
    Signature,
    Asset,
    Price,
    Memo,
    cryptoUtils,
    utils,
    Types,
    BlockchainMode,
    getVestingSharePrice,
    getVests,
    VERSION,
    DEFAULT_CHAIN_ID,
    NETWORK_ID
};

// Utility functions
export {
    normalizeAccount,
    getRandomBytes,
    bytesToHex,
    translateAssetFromChain,
    translateAssetToChain,
    parseAsset,
    formatAssetString,
    detectContentType,
    estimatePinEntropy
};

// Re-export SDK utility helpers (deferred — utils populated by JSLoader at init)
const waitForEvent = (...args) => utils.waitForEvent(...args);
const retryingFetch = (...args) => utils.retryingFetch(...args);
export { waitForEvent, retryingFetch };