import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Typography from "@material-ui/core/Typography";
import TextField from "@material-ui/core/TextField";
import DialogActions from "@material-ui/core/DialogActions";
import DialogContent from "@material-ui/core/DialogContent";
import Button from "@material-ui/core/Button";
import Dialog from "@material-ui/core/Dialog";
import Slider from "@material-ui/core/Slider";
import Tooltip from "@material-ui/core/Tooltip";
import LinearProgress from "@material-ui/core/LinearProgress";
import Collapse from "@material-ui/core/Collapse";
import ButtonBase from "@material-ui/core/ButtonBase";
import SwapHorizRounded from "@material-ui/icons/SwapHorizRounded";
import RadioButtonCheckedRounded from "@material-ui/icons/RadioButtonCheckedRounded";
import RadioButtonUncheckedRounded from "@material-ui/icons/RadioButtonUncheckedRounded";
import PixaSupra from "../icons/PixaSupra";
import PixaLiquid from "../icons/PixaLiquid";
import AmountInput from "./AmountInput";
import WalletMarket from "./WalletMarket";

import { t } from "../utils/text";
import { formatAmount, formatDateTime, formatNumber, formatPercent, formatWorth, resolveLocale } from "../utils/numberFormat";
import { floorTo } from "../utils/amount";
import { gatedInterval } from "../utils/visibility";
import {
    BOOK_DEPTH, OFFER_DAYS, TRADES_SHOWN, WEEKLY_PERCENT,
    bestOf, capacityOf, ordersFor, priceDecimals, printingStopped,
    quoteCollateralized, quoteConversion, quoteMarket, quoteOffer,
    readBook, readPrice, readTicker, readTrades, supplyLimitOf, wantedAt,
} from "../utils/market";
import { waitingAtHardforkText } from "../utils/conversionTexts";

import { withLanguage } from "../utils/withLanguage";
const styles = (theme) => ({
    slider: {
        margin: "16px 16px 32px 16px",
        width: "calc(100% - 32px)",
        "& .MuiSlider-valueLabel": { color: "#fff" },
        "& .MuiSlider-valueLabel > span > span": { color: "#000" },
        "& .MuiSlider-thumb": { boxShadow: "0px 0px 0px 14px rgb(255 255 255 / 16%)" },
        "& .MuiSlider-active.MuiSlider-thumb": {
            boxShadow: "0px 0px 0px 14px rgb(255 255 255 / 24%)",
        },
    },
    darkGreyDialog: {
        backgroundColor: "#181818ff !important",
        "& .MuiButton-contained.Mui-disabled": {
            opacity: 0.35,
        },
    },
    progress: {
        margin: "16px 0px 16px 0px !important",
        "&.MuiLinearProgress-colorPrimary": {
            backgroundColor: "#222",
        },
        "& div.MuiLinearProgress-barColorPrimary": {
            backgroundColor: "#666",
        },
    },
    // Both rows: side by side, one under the other on a phone.
    amounts: {
        display: "flex",
        flexWrap: "wrap",
        columnGap: 16,
        "& > div": { flex: "1 1 220px", minWidth: 0 },
    },
    methods: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
        gap: 8,
        margin: "8px 0px",
    },
    method: {
        flexDirection: "column",
        alignItems: "stretch",
        justifyContent: "flex-start",
        textAlign: "left",
        padding: "14px 16px 16px 16px",
        borderRadius: 21,
        color: "#bdbdbd",
        backgroundColor: "#101010",
        transition: "background-color 150ms ease, color 150ms ease",
        "&:hover": { backgroundColor: "#141414" },
        "&.Mui-focusVisible": { boxShadow: "0 0 0 2px #666" },
        "&[aria-checked=\"true\"]": { color: "#fff", backgroundColor: "#2a2a2a" },
        "&.Mui-disabled": { color: "#666" },
    },
    methodTitle: {
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: 8,
        fontSize: 15,
        fontWeight: 600,
        lineHeight: "24px",
        "& svg": { fontSize: 20, marginTop: 2 },
    },
    methodText: {
        marginTop: 6,
        fontSize: 13,
        lineHeight: "18px",
        color: "#a0a0a0",
    },
    // Under the price: the two prices one may want, each a tap away.
    prices: {
        margin: "0px 21px 16px 4px",
        textAlign: "right",
        "& > span": { display: "block" },
        "& button": {
            padding: 0,
            border: 0,
            background: "none",
            color: "inherit",
            font: "inherit",
            textDecoration: "underline",
            cursor: "pointer",
            "&:focus-visible": { outline: "2px solid #666", outlineOffset: 2 },
        },
    },
    priceText: {
        margin: "20px 4px 16px 4px",
        lineHeight: "18px",
        fontSize: 13,
        color: "#a0a0a0",
        [theme.breakpoints.down("xs")]: { marginTop: 0 },
    },
});

const SLIDER_MARKS = [
    { value: 0, label: "0%" },
    { value: 25, label: "25%" },
    { value: 50, label: "50%" },
    { value: 75, label: "75%" },
    { value: 100, label: "100%" },
];

// Chain assets (PXA / PXS) carry 3 decimals.
const DECIMALS = 3;

// Two methods. The chain's own conversion (Hive's rules, unchanged — see
// pixagram-blockchain/information, 05-pixa-supra/haircut-corridor-and-settlement.md):
//   PXA → PXS  `collateralized_convert`. The PXA is locked as collateral and half
//              of it is converted at once, at the lowest PXA price of the feed's
//              last 3.5 days plus a 5% fee. About 3.5 days later the chain burns
//              what that PXS cost at the median then (fee included) and returns
//              the rest of the collateral. Refused while the PXS supply is above
//              its limit: the chain then creates no PXS.
//   PXS → PXA  `convert`. No fee. The PXS leaves the balance now and the PXA is paid
//              about 3.5 days later, at the median feed in force at that moment.
// From hardfork 32 on the account's PXP limit how much it converts in seven days,
// both ways, and new PXS also need PXP worth more than all the PXS it holds.
// PXS → PXA never pays more PXA than the PXS were worth at the start: if PXA
// falls, the PXS that were not needed come back. (utils/market, conversionLimitsOf)
// A `convert` from before that still waits when the hardfork starts is not paid:
// its PXS come back at the end of its 3.5 days. The dialog says so until then.
// Or the market, the chain's own PXA/PXS book (utils/market): sold at once to
// the orders that are open there, whole or not at all; or, once a price is
// typed, an offer at that price, which waits in the book for a taker.
//
// The chain's conversion is the default, and the market takes its place while
// it is refused. An account on the transfer blacklist of the witnesses has
// neither.
const COLLATERAL_CONVERTED_SHARE = 0.5; // 200% collateral: half is converted at once
const COLLATERALIZED_FEE = 0.05;        // PXA → PXS only

// How often the market is read while it shows. The chain makes a block every 3 s.
const MARKET_EVERY_MS = 10000;
// From how far below the witnesses' price a market conversion says so.
const NOTABLE_LOSS = 0.1;

const toMillis = (amount) => Math.round(amount * 1000);

/** One of the two methods: a radio button the size of a card. */
const MethodCard = ({ classes, checked, title, text, ...other }) => (
    <ButtonBase focusRipple role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} className={classes.method} {...other}>
        <Typography component="span" variant="subtitle2" className={classes.methodTitle}>
            {title}
            {checked ? <RadioButtonCheckedRounded /> : <RadioButtonUncheckedRounded />}
        </Typography>
        <Typography component="span" variant="body2" className={classes.methodText}>{text}</Typography>
    </ButtonBase>
);

class PixaWalletSwapDialog extends React.PureComponent {
    constructor(props) {
        super(props);
        this.state = {
            _maxPXS: props.maxPXS || 0,
            _maxPXA: props.maxPXA || 0,
            // The amount asked for. The market may take less of it (render).
            _amount: 0,
            _isDragging: false,
            _tempPercent: 0,
            _wasOpen: false,
            type: props.type || "PIXA",
            // The market was chosen. It also applies while the chain refuses
            // the conversion, see _onMarket.
            _market_chosen: false,
            // The price typed, PXS for one PXA; null for the best offers.
            _price: null,
            // Read when the dialog opens (the wallet's copy may be hours old),
            // and the market every few seconds while it shows.
            _globalProps: null,
            _lowestPrice: null,
            _medianPrice: null,
            _limited: null,         // whether hardfork 32 is live; null until it is read
            _limits: null,          // what the account can convert (from hardfork 32 on)
            _market: null,          // { book, ticker, trades }
        };
    }

    componentDidMount() { this._sync_reads(); }
    componentDidUpdate() { this._sync_reads(); }
    componentWillUnmount() {
        this._reading = false;
        if (this._stop_market) this._stop_market();
    }

    static getDerivedStateFromProps(nextProps, prevState) {
        const updates = {};
        const isOpening = !!nextProps.open && !prevState._wasOpen;
        const isClosing = !nextProps.open && prevState._wasOpen;

        if (nextProps.type && nextProps.type !== prevState.type) {
            updates.type = nextProps.type;
            updates._amount = 0;
            updates._tempPercent = 0;
            updates._price = null;
        }

        if (isOpening) {
            updates._amount = 0;
            updates._tempPercent = 0;
            updates._isDragging = false;
            updates._market_chosen = false;
            updates._price = null;
            updates._market = null;
        }

        if (isClosing) {
            updates._amount = 0;
        }

        updates._wasOpen = !!nextProps.open;

        if (nextProps.maxPXS !== undefined && nextProps.maxPXS !== prevState._maxPXS) {
            updates._maxPXS = nextProps.maxPXS;
        }
        if (nextProps.maxPXA !== undefined && nextProps.maxPXA !== prevState._maxPXA) {
            updates._maxPXA = nextProps.maxPXA;
        }

        return Object.keys(updates).length > 0 ? updates : null;
    }

    // ── What the dialog reads from the chain, while it is open ─────────────

    _sync_reads = () => {
        const { open, api } = this.props;
        const reading = !!(open && api);
        if (reading !== !!this._reading) {
            this._reading = reading;
            if (reading) this._read_rules();
        }
        const market = reading && this._onMarket();
        if (market && !this._stop_market) this._stop_market = this._watch_market();
        if (!market && this._stop_market) { this._stop_market(); this._stop_market = null; }
    };

    // Whether PXA → PXS is open, the prices, and what the account can convert.
    // (These reads answer null instead of failing.)
    _read_rules = async () => {
        const { api, account } = this.props;
        const { globalProps, feed, limited, limits } = await api.globals.getConversionRules(account);
        if (this._reading) this.setState({
            _globalProps: globalProps,
            _lowestPrice: feed && feed.current_min_history,
            _medianPrice: feed && feed.current_median_history,
            _limited: limited,
            _limits: limits,
        });
    };

    _watch_market = () => {
        const { market } = this.props.api;
        let busy = false;
        let stopped = false;
        const read = async () => {
            if (busy) return;
            busy = true;
            const [book, ticker, trades] = await Promise.all([
                market.getOrderBook(BOOK_DEPTH), market.getTicker(), market.getRecentTrades(TRADES_SHOWN),
            ]);
            busy = false;
            if (stopped) return;
            // A part that did not come keeps what it showed.
            this.setState(({ _market: last }) => ({
                _market: {
                    book: readBook(book) || (last && last.book) || null,
                    ticker: readTicker(ticker) || (last && last.ticker) || null,
                    trades: trades ? readTrades(trades) : (last && last.trades) || null,
                },
            }));
        };
        read();
        const clear = gatedInterval(read, MARKET_EVERY_MS, { fireOnResume: true });
        return () => { stopped = true; clear(); };
    };

    // ── Method ─────────────────────────────────────────────────────────────

    // The chain refuses PXA → PXS, and only that way, while it creates no PXS.
    _suspended = () => this._currency() === "PXA"
        && printingStopped(this.state._globalProps || this.props.globalProps);

    // No value leaves an account that the witnesses have put on their transfer
    // blacklist: the market is closed to it as well.
    _restricted = () => !!(this.state._limits && this.state._limits.restricted);

    // How much of this currency the chain converts for the account right now,
    // { max, reason }; null before hardfork 32, and until it is read.
    _limit = () => this.state._limits && this.state._limits[this._currency()];

    // Whether the chain refuses its own conversion, whatever the amount.
    _refused = () => {
        const limit = this._limit();
        return this._restricted() || this._suspended() || (!!limit && limit.max <= 0);
    };

    // Why it does.
    _refusalText = () => (this._restricted()
        ? t("components.chain_refusals.restricted_no_value_can_leave", { account: this.props.account })
        : this._suspended() || this._limit().reason === "supply"
            ? t("components.pixa_wallet_swap_dialog.suspended_the_pxs_supply_is_above", {
                limit: formatPercent(supplyLimitOf(this.state._globalProps || this.props.globalProps), 0),
            })
            : this._limitText());

    // What holds the conversion back, what it leaves, and when there is more.
    _limitText = () => {
        const { max, reason } = this._limit();
        const { limit, used, stake, returns } = this.state._limits;
        const currency = this._currency();
        const next = returns.find((r) => r[currency] > 0);
        const amountLeft = max > 0 && t("components.pixa_wallet_swap_dialog.right_now_you_can_convert_at_most", {
            amount: formatAmount(max / 1000, currency, { min: 0, max: DECIMALS }),
        });
        const parts = reason === "stake" ? [t("components.chain_refusals.your_pxp_has_to_be_worth_more"), amountLeft]
            : reason === "supply" ? [t("components.chain_refusals.the_pxs_supply_would_reach_its_limit"), amountLeft]
                : [
                    t(currency === "PXA"
                        ? "components.pixa_wallet_swap_dialog.in_seven_days_you_can_create_pxs"
                        : "components.pixa_wallet_swap_dialog.in_seven_days_you_can_convert_pxs",
                    { percent: formatPercent(WEEKLY_PERCENT[currency], 0) }),
                    amountLeft || t(limit > 0 && used > 0 ? "components.pixa_wallet_swap_dialog.nothing_of_that_is_left"
                        : limit > 0 || stake > 0 ? "components.pixa_wallet_swap_dialog.the_pxp_that_counts_is_worth_too_little"
                            : "components.pixa_wallet_swap_dialog.you_have_no_pxp"),
                    next && t("components.pixa_wallet_swap_dialog.of_your_limit_comes_back", {
                        amount: formatAmount(next[currency] / 1000, currency, { min: 0, max: DECIMALS }),
                        date: formatDateTime(next.time),
                    }),
                ];
        return parts.filter(Boolean).join(" ");
    };

    // The same, next to the amount: the weekly limit always, the other two when
    // they leave less than the balance.
    _limitNotice = () => {
        const limit = !this._onMarket() && !this._refused() && this._limit();
        return limit && (limit.reason === "power" || limit.max / 1000 < this._balance()) ? this._limitText() : "";
    };

    _onMarket = () => !this._restricted() && (this.state._market_chosen || this._refused());

    _choose_market = (_market_chosen) => this.setState({ _market_chosen });

    // The arrow keys move between the two cards, as between radio buttons.
    _on_method_key = (e) => {
        if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key) || this._refused()) return;
        e.preventDefault();
        const market = !this._onMarket();
        this._choose_market(market);
        const cards = e.currentTarget.querySelectorAll("[role=radio]");
        if (cards[market ? 1 : 0]) cards[market ? 1 : 0].focus();
    };

    // ── Amounts ────────────────────────────────────────────────────────────

    _clamp = (v, min, max) => Math.max(min, Math.min(max, v));

    _balance = () => {
        const { _maxPXS, _maxPXA, type } = this.state;
        const t = (type || "").toUpperCase();
        return t === "SUPRA" ? _maxPXS : _maxPXA;
    };

    // The market's book, once read; null while another method is used.
    _book = () => {
        const { _market } = this.state;
        return this._onMarket() && _market ? _market.book : null;
    };

    // The orders a conversion at the best offers trades with; null when that
    // is not what is being done.
    _orders = () => {
        const book = this._book();
        return book && this.state._price == null ? ordersFor(book, this._currency()) : null;
    };

    // The balance, or what the best offers can take of it, or the chain.
    _currentMax = () => {
        if (this._restricted()) return 0;
        const balance = this._balance();
        const orders = this._orders();
        const limit = !this._onMarket() && this._limit();
        return Math.min(balance, orders ? capacityOf(orders) / 1000 : limit ? limit.max / 1000 : balance);
    };

    _currency = () => {
        const t = (this.state.type || "").toUpperCase();
        return t === "SUPRA" ? "PXS" : "PXA";
    };

    _otherCurrency = () => {
        const t = (this.state.type || "").toUpperCase();
        return t === "SUPRA" ? "PXA" : "PXS";
    };

    // PXA per PXS at the witness median feed, the rate conversions settle at;
    // 0 while it is not known. The wallet hands it over apart from the prices
    // in USD (api.prices): a conversion is worked out without a market price.
    // (The internal-market ticker used before is not what conversions use, and
    // it fell back to a hard-coded 57.)
    _feedRatio = () => {
        const ratio = Number(this.props.pxaPerPxs);
        return Number.isFinite(ratio) && ratio > 0 ? ratio : 0;
    };

    // Estimate of what the chain's conversion pays: PXS credited at once for
    // PXA → PXS, PXA paid at settlement for PXS → PXA. NaN while the feed
    // is unknown. Goes by the wallet's median until the chain's prices are read.
    _computeOtherAmount = (amount) => {
        const ratio = this._feedRatio();
        const kind = (this.state.type || "").toUpperCase();
        const paid = kind === "SUPRA"
            ? quoteConversion(toMillis(amount), this.state._medianPrice)
            : quoteCollateralized(toMillis(amount), this.state._lowestPrice);
        if (paid != null) return paid / 1000;
        if (!(ratio > 0)) return NaN;
        return kind === "SUPRA"
            ? amount * ratio
            : (amount * COLLATERAL_CONVERTED_SHARE) / (ratio * (1 + COLLATERALIZED_FEE));
    };

    // Why the maximum on the market is not the balance.
    _shortage = () => {
        if (!this._orders()) return "";
        const currency = this._currency();
        const max = this._currentMax();
        if (max >= this._balance()) return "";
        return max > 0
            ? t("components.pixa_wallet_swap_dialog.the_market_only_has_offers_for", { amount: formatAmount(max, currency, { min: 0, max: DECIMALS }) })
            : t("components.pixa_wallet_swap_dialog.there_are_no_offers_for_your", { currency });
    };

    // What a conversion on the market brings, or asks for, when that is far
    // below the witnesses' price.
    _priceWarning = (amount, received, key) => {
        const ratio = this._feedRatio();
        if (!(ratio > 0)) return "";
        const loss = 1 - received / (this._currency() === "PXA" ? amount / ratio : amount * ratio);
        return loss >= NOTABLE_LOSS
            ? t(key, { percent: formatPercent(loss * 100, 0) })
            : "";
    };

    // ── A price of one's own ───────────────────────────────────────────────

    _set_price = (_price) => this.setState({ _price });

    _onPriceChange = (e) => this._set_price(e?.target?.value ?? "");

    // The offer that this amount makes at the price typed: what it asks for
    // (`wanted`), what of it is sold right away and what waits (quoteOffer).
    // null without a price, and until the market is read.
    _offer = (millis) => {
        const book = this._book();
        const currency = this._currency();
        const wanted = book && wantedAt(readPrice(this.state._price), currency, millis);
        return wanted ? { wanted, ...quoteOffer(currency === "PXS" ? book.all.asks : book.all.bids, millis, wanted) } : null;
    };

    // What becomes of the offer, next to its price.
    _offerText = (offer) => {
        const days = OFFER_DAYS;
        if (!offer || !offer.sold) return t("components.pixa_wallet_swap_dialog.your_offer_waits_on_the_market", { days });
        if (!offer.waits) return t("components.pixa_wallet_swap_dialog.the_market_already_pays_this_price");
        return t("components.pixa_wallet_swap_dialog.a_part_is_sold_right_away", {
            amount: formatAmount(offer.sold / 1000, this._currency(), { min: 0, max: DECIMALS }),
            days,
        });
    };

    _handleAmountFromPercent = (percent) => {
        const max = this._currentMax();
        const p = this._clamp(Number(percent) || 0, 0, 100);
        this.setState({ _amount: floorTo((max * p) / 100, DECIMALS) });
    };

    _handlePercentFromAmount = (amount) => {
        this.setState({ _amount: floorTo(this._clamp(Number(amount) || 0, 0, this._currentMax()), DECIMALS) });
    };

    _onSliderChange = (_, value) => {
        const v = Array.isArray(value) ? value[0] : value;
        this.setState({ _isDragging: true, _tempPercent: v });
    };

    _onSliderChangeCommitted = (_, value) => {
        const v = Array.isArray(value) ? value[0] : value;
        this._handleAmountFromPercent(v);
        this.setState({ _isDragging: false, _tempPercent: v });
    };

    _onTextChange = (e) => {
        const raw = e?.target?.value ?? "0";
        this._handlePercentFromAmount(raw);
    };

    _onMaxClick = () => {
        const max = this._currentMax();
        this._handlePercentFromAmount(max);
    };

    toggleCurrency = () => {
        if (typeof this.props.onToggleCurrency === "function") {
            this.props.onToggleCurrency(
                (this.state.type || "").toUpperCase() === "PIXA" ? "SUPRA" : "PIXA"
            );
        }
    };

    shouldComponentUpdate(nextProps, nextState) {
        if (nextState._isDragging && this.state._isDragging) {
            return nextState._tempPercent !== this.state._tempPercent;
        }
        return true;
    }

    // The price of a market conversion: what the best offers come to, until
    // another one is typed.
    _render_price = ({ quote, offer, displayAmount, warning, locale }) => {
        const { classes } = this.props;
        const { _price, _market } = this.state;
        const best = bestOf(ordersFor(_market && _market.book, this._currency()));
        const ratio = this._feedRatio();
        const text = (price) => (price > 0 ? price.toFixed(priceDecimals(price)) : "");
        const shown = (price) => formatNumber(price, priceDecimals(price));
        const paid = quote ? quote.received / toMillis(displayAmount) : 0;
        const atBest = quote ? (this._currency() === "PXS" ? 1 / paid : paid) : best && best.price;
        return (
            <div className={classes.amounts}>
                <div>
                    <TextField
                        style={{ margin: "16px 0px 8px 0px" }}
                        fullWidth
                        onChange={this._onPriceChange}
                        label={t("components.pixa_wallet_swap_dialog.price_for_one_pxa")}
                        variant="filled"
                        value={_price != null ? _price : text(atBest)}
                        InputLabelProps={{ shrink: true }}
                        InputProps={{
                            inputComponent: AmountInput,
                            inputProps: { currency: "PXS", locale, decimals: 12 },
                        }}
                    />
                    <Typography variant="body2" color="textSecondary" component="p" className={classes.prices}>
                        {best ? (
                            <span>{t("components.pixa_wallet_swap_dialog.best_offer")} <button type="button" onClick={() => this._set_price(null)}>{shown(best.price)}</button></span>
                        ) : null}
                        {ratio > 0 ? (
                            <span>{t("components.pixa_wallet_swap_dialog.witnesses_price")} <button type="button" onClick={() => this._set_price(text(1 / ratio))}>{shown(1 / ratio)}</button></span>
                        ) : null}
                    </Typography>
                </div>
                <div>
                    <Typography variant="body2" component="p" className={classes.priceText} aria-live="polite">
                        {_price == null
                            ? t("components.pixa_wallet_swap_dialog.sold_right_away_whole_or_nothing")
                            : [warning, this._offerText(offer)].filter(Boolean).join(" ")}
                    </Typography>
                </div>
            </div>
        );
    };

    render() {
        const { classes, open, onClose, onConfirm } = this.props;
        const {
            _amount,
            _isDragging,
            _tempPercent,
            _market,
            _price,
            _limited,
            _limits,
        } = this.state;

        const currency = this._currency();
        const otherCurrency = this._otherCurrency();
        const max = this._currentMax();
        const refused = this._refused();
        const onMarket = this._onMarket();
        const orders = this._orders();
        // On the market, as much of the amount asked for as the open orders take;
        // by the chain, as much as it lets the account convert.
        const displayAmount = floorTo(orders || (_limits && !onMarket) ? Math.min(_amount, max) : _amount, DECIMALS);
        const displayPercent = Math.round(_isDragging ? _tempPercent : max > 0 ? (displayAmount / max) * 100 : 0);
        const quote = orders ? quoteMarket(orders, toMillis(displayAmount)) : null;
        const ownPrice = onMarket && _price != null;
        const offer = ownPrice ? this._offer(toMillis(displayAmount)) : null;
        // All that the offer brings, once the part that waits is taken too.
        const brings = offer ? offer.received + offer.asks : quote ? quote.received : 0;
        // No PXA is announced for a conversion that hardfork 32 will leave unpaid.
        const otherAmount = onMarket ? brings / 1000
            : currency === "PXS" && _limited === false ? NaN : this._computeOtherAmount(displayAmount);
        // Rounded down to the chain's 3 decimals, as the chain does. Without
        // the feed there is no telling, which is not the same as 0.
        const otherKnown = Number.isFinite(otherAmount);
        const displayOtherAmount = otherKnown ? floorTo(otherAmount, DECIMALS) : 0;
        // Worth of the amount received, in the user's reference currency. It sits
        // under "Receive", and for PXA → PXS it is about half the worth of the PXA
        // locked (the other half comes back later). Prices come from the wallet
        // (api.prices) — nothing is hard-coded — and the line is simply not shown
        // while they are unknown.
        const { pixaUsdPrice, pxsUsdPrice, fiatRate, fiatCurrency } = this.props;
        const fiatValue = otherKnown
            ? formatWorth(displayOtherAmount, otherCurrency === "PXA" ? pixaUsdPrice : pxsUsdPrice, fiatRate, fiatCurrency)
            : "";
        const locale = resolveLocale();
        const noBalance = this._balance() <= 0;
        const amountInvalid = displayAmount <= 0 || displayAmount > max || (onMarket && !quote && !offer);
        const warning = quote ? this._priceWarning(displayAmount, displayOtherAmount, "components.pixa_wallet_swap_dialog.less_than_at_the_witnesses_price")
            : offer ? this._priceWarning(displayAmount, offer.wanted / 1000, "components.pixa_wallet_swap_dialog.you_ask_less_than_the_witnesses_price")
                : "";
        const shortage = this._shortage();
        const notice = ownPrice ? "" : [
            warning, shortage, shortage && t("components.pixa_wallet_swap_dialog.you_can_also_make_an_offer"), this._limitNotice(),
        ].filter(Boolean).join(" ");
        // Kept while the line folds away.
        if (notice) this._last_notice = notice;

        return (
            <Dialog
                open={!!open}
                fullWidth
                disablePortal={false}
                onClose={onClose}
                keepMounted={false}
                PaperProps={{ classes: { root: classes.darkGreyDialog } }}
            >
                <DialogContent>
                    <Typography component="h2" variant="h6">
                        {t("components.pixa_wallet_swap_dialog.convert_to", {
                            currency: currency,
                            otherCurrency: otherCurrency
                        })}
                    </Typography>

                    <Slider
                        color="secondary"
                        className={classes.slider}
                        value={displayPercent}
                        onChange={this._onSliderChange}
                        onChangeCommitted={this._onSliderChangeCommitted}
                        valueLabelDisplay="auto"
                        marks={SLIDER_MARKS}
                        min={0}
                        max={100}
                        step={1}
                    />

                    <Collapse in={displayAmount > max}>
                        <Typography
                            variant="body2"
                            color="textSecondary"
                            component="p"
                            style={{
                                margin: "8px 21px 16px 21px",
                                textAlign: "left",
                            }}
                        >
                            {t(
                                "components.pixa_wallet_swap_dialog.error_the_amount_is_above_your_balance"
                            )}
                        </Typography>
                    </Collapse>

                    <div className={classes.amounts}>
                        <div>
                            <TextField
                                style={{ margin: "16px 0px 8px 0px" }}
                                fullWidth
                                onChange={this._onTextChange}
                                label={t("components.pixa_wallet_swap_dialog.convert")}
                                variant="filled"
                                value={displayAmount}
                                InputLabelProps={{ shrink: true }}
                                InputProps={{
                                    inputComponent: AmountInput,
                                    inputProps: { currency, locale, max },
                                    endAdornment: (
                                        <Tooltip
                                            title={t("components.pixa_wallet_swap_dialog.swap_instead_of", {
                                                otherCurrency: otherCurrency,
                                                currency: currency
                                            })}
                                        >
                                            <Button onClick={this.toggleCurrency}>
                                                <SwapHorizRounded
                                                    style={{ marginRight: "4px" }}
                                                />{" "}
                                                {otherCurrency}
                                            </Button>
                                        </Tooltip>
                                    ),
                                    startAdornment:
                                        currency !== "PXA" ? (
                                            <PixaSupra
                                                style={{
                                                    margin: "0px 8px -24px 0px",
                                                    fontSize: "1.5em",
                                                }}
                                            />
                                        ) : (
                                            <PixaLiquid
                                                style={{
                                                    margin: "0px 8px -24px 0px",
                                                    fontSize: "1.5em",
                                                }}
                                            />
                                        ),
                                }}
                            />
                            <Typography
                                variant="body2"
                                color="textSecondary"
                                component="p"
                                style={{
                                    margin: "0px 21px 16px 21px",
                                    textAlign: "right",
                                }}
                            >
                                <span>{t("components.pixa_wallet_swap_dialog.maxima")} </span>
                                <span
                                    onClick={this._onMaxClick}
                                    style={{
                                        cursor: "pointer",
                                        textDecoration: "underline",
                                    }}
                                >{formatAmount(max, currency, { min: 0, max: 3 })}</span>
                            </Typography>
                        </div>
                        <div>
                            <TextField
                                style={{ margin: "16px 0px 8px 0px" }}
                                fullWidth
                                label={t("components.pixa_wallet_swap_dialog.receive")}
                                variant="filled"
                                disabled
                                value={otherKnown ? formatAmount(displayOtherAmount, otherCurrency, { min: 0, max: DECIMALS }) : "–"}
                                InputLabelProps={{ shrink: true }}
                                InputProps={{
                                    startAdornment:
                                        otherCurrency !== "PXA" ? (
                                            <PixaSupra
                                                style={{
                                                    margin: "0px 8px -24px 0px",
                                                    fontSize: "1.5em",
                                                }}
                                            />
                                        ) : (
                                            <PixaLiquid
                                                style={{
                                                    margin: "0px 8px -24px 0px",
                                                    fontSize: "1.5em",
                                                }}
                                            />
                                        ),
                                }}
                            />
                            <Typography
                                variant="body2"
                                color="textSecondary"
                                component="p"
                                style={{
                                    margin: "0px 21px 24px 21px",
                                    textAlign: "right",
                                }}
                            >{fiatValue ? t("components.pixa_wallet_dialog.worth_about", { fiat: fiatValue }) : ""}</Typography>
                        </div>
                    </div>
                    <Collapse in={!!notice}>
                        <Typography
                            variant="body2"
                            component="p"
                            style={{ margin: "0px 21px 16px 21px" }}
                        >{notice || this._last_notice}</Typography>
                    </Collapse>

                    <Typography id="swap-method" component="h3" variant="subtitle1">
                        {t("components.pixa_wallet_swap_dialog.choose_method")}
                    </Typography>
                    <div className={classes.methods} role="radiogroup" aria-labelledby="swap-method" onKeyDown={this._on_method_key}>
                        {/* How this direction settles: what arrives now, what later, the fee. */}
                        <MethodCard
                            classes={classes}
                            checked={!onMarket}
                            disabled={refused}
                            onClick={() => this._choose_market(false)}
                            title={t("components.pixa_wallet_swap_dialog.collateralized_conversion")}
                            text={refused
                                ? this._refusalText()
                                : currency === "PXA"
                                    ? t("components.pixa_wallet_swap_dialog.half_of_the_pxa_is_converted_at")
                                    : _limits
                                        ? t("components.pixa_wallet_swap_dialog.no_fee_never_more_than_today")
                                        : _limited === false
                                            ? waitingAtHardforkText()
                                            : t("components.pixa_wallet_swap_dialog.no_fee_the_pxs_leaves_your_balance")}
                        />
                        <MethodCard
                            classes={classes}
                            checked={onMarket}
                            disabled={this._restricted()}
                            onClick={() => this._choose_market(true)}
                            title={t("components.pixa_wallet_swap_dialog.market_conversion")}
                            text={t("components.pixa_wallet_swap_dialog.sold_on_the_chains_own_market")}
                        />
                    </div>
                    <Collapse in={onMarket} mountOnEnter unmountOnExit>
                        {this._render_price({ quote, offer, displayAmount, warning, locale })}
                        <WalletMarket
                            market={_market}
                            currency={currency}
                            amount={ownPrice && !offer ? 0 : toMillis(displayAmount)}
                            offer={offer}
                        />
                    </Collapse>
                </DialogContent>
                <DialogActions
                    style={{ textAlign: "right" }}
                    className={classes.darkGreyActions}
                >
                    <Button variant="text" color="primary" onClick={onClose}>{t("words.cancel", {TUC: true})} </Button>
                    <Tooltip
                        title={
                            noBalance
                                ? t("components.pixa_wallet_swap_dialog.you_dont_have_any_to_swap", {
                                    currency: currency
                                })
                                : ""
                        }
                        disableHoverListener={!noBalance && !amountInvalid}
                        disableFocusListener={!noBalance && !amountInvalid}
                        disableTouchListener={!noBalance && !amountInvalid}
                    >
                            <span>
                                <Button
                                    variant="contained"
                                    color="primary"
                                    autoFocus
                                    onClick={() => onConfirm?.(displayAmount, currency, (quote || offer) && {
                                        received: displayOtherAmount,
                                        minimum: (offer ? offer.wanted : quote.minimum) / 1000,
                                        offer: !!offer,
                                        warning,
                                    }, _limits && !onMarket && currency === "PXS" ? displayOtherAmount : null)}
                                    disabled={noBalance || amountInvalid}
                                >{t("words.confirm", {TUC: true})} </Button>
                            </span>
                    </Tooltip>
                </DialogActions>
            </Dialog>
        );
    }
}

export default withLanguage(withStyles(styles)(PixaWalletSwapDialog));