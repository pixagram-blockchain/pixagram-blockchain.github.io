import * as React from "preact/compat";
import { NumericFormat } from "react-number-format";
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
import WalletMarket from "./WalletMarket";

import { t } from "../utils/text";
import { formatAmount, formatFiatFromUsd, formatPercent, numericInputProps, resolveLocale } from "../utils/numberFormat";
import { gatedInterval } from "../utils/visibility";
import {
    BOOK_DEPTH, TRADES_SHOWN,
    capacityOf, ordersFor, printingStopped, quoteCollateralized, quoteMarket,
    readBook, readTicker, readTrades, supplyLimitOf,
} from "../utils/market";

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
});

const SLIDER_MARKS = [
    { value: 0, label: "0%" },
    { value: 25, label: "25%" },
    { value: 50, label: "50%" },
    { value: 75, label: "75%" },
    { value: 100, label: "100%" },
];

// Round DOWN to `d` decimals so the amount can never exceed the balance
// (9.278 must not become 9.28). The epsilon absorbs float noise.
const floorTo = (v, d) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const f = Math.pow(10, d);
    return Math.floor(n * f + 1e-9) / f;
};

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
//              Never refused.
// Or the market: an order sold at once to the open orders of the chain's own
// PXA/PXS book, whole or not at all (utils/market).
//
// The chain's conversion is the default, and the market takes its place while
// it is refused.
const COLLATERAL_CONVERTED_SHARE = 0.5; // 200% collateral: half is converted at once
const COLLATERALIZED_FEE = 0.05;        // PXA → PXS only

// How often the market is read while it shows. The chain makes a block every 3 s.
const MARKET_EVERY_MS = 10000;
// From how far below the witnesses' price a market conversion says so.
const NOTABLE_LOSS = 0.1;

const toMillis = (amount) => Math.round(amount * 1000);

const NumberFormatCustom = React.memo(
    React.forwardRef(function NumberFormatCustom(props, ref) {
        const { onChange, currency, locale, name, ...other } = props;
        // NumericFormat settles on a value in an effect, and Preact runs effects
        // after the next paint. A key pressed before that finds it one step
        // behind, and it then flips between the two values forever. Rendering it
        // once more after each key runs the effect right away.
        const typed = React.useRef(false);
        const [, settle] = React.useState(0);
        React.useLayoutEffect(() => {
            if (!typed.current) return;
            typed.current = false;
            settle((n) => n + 1);
        });
        return (
            <NumericFormat
                {...other}
                getInputRef={ref}
                onValueChange={(values, { source }) => {
                    // Only what is typed: the market also changes the amount shown.
                    if (source !== "event") return;
                    typed.current = true;
                    onChange?.({
                        target: { name, value: values.value },
                    });
                }}
                {...numericInputProps(locale)}
                thousandsGroupStyle="thousand"
                decimalScale={DECIMALS}
                fixedDecimalScale={false}
                allowNegative={false}
                allowLeadingZeros={true}
                suffix={` ${currency}`}
            />
        );
    })
);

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
            // Read when the dialog opens (the wallet's copy may be hours old),
            // and the market every few seconds while it shows.
            _globalProps: null,
            _lowestPrice: null,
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
        }

        if (isOpening) {
            updates._amount = 0;
            updates._tempPercent = 0;
            updates._isDragging = false;
            updates._market_chosen = false;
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

    // Whether PXA → PXS is open, and the price it is paid at. (These reads
    // answer null instead of failing.)
    _read_rules = async () => {
        const { globals } = this.props.api;
        const [_globalProps, feed] = await Promise.all([globals.getDynamicGlobalProperties(), globals.getFeedHistory()]);
        if (this._reading) this.setState({ _globalProps, _lowestPrice: feed && feed.current_min_history });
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

    _onMarket = () => this.state._market_chosen || this._suspended();

    _choose_market = (_market_chosen) => this.setState({ _market_chosen });

    // The arrow keys move between the two cards, as between radio buttons.
    _on_method_key = (e) => {
        if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key) || this._suspended()) return;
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

    // The orders the market has for this direction; null while it is not used,
    // or not read yet.
    _orders = () => {
        const { _market } = this.state;
        return this._onMarket() && _market && _market.book ? ordersFor(_market.book, this._currency()) : null;
    };

    // The balance, or what the market can take of it.
    _currentMax = () => {
        const balance = this._balance();
        const orders = this._orders();
        return orders ? Math.min(balance, capacityOf(orders) / 1000) : balance;
    };

    _currency = () => {
        const t = (this.state.type || "").toUpperCase();
        return t === "SUPRA" ? "PXS" : "PXA";
    };

    _otherCurrency = () => {
        const t = (this.state.type || "").toUpperCase();
        return t === "SUPRA" ? "PXA" : "PXS";
    };

    // PXA per PXS at the witness median feed. The wallet prices PXS as
    // PXA × that feed ratio (api.prices), so dividing the two USD prices gives
    // the rate conversions settle at. (The internal-market ticker used before
    // is not what conversions use, and it fell back to a hard-coded 57.)
    _feedRatio = () => {
        const pxaUsd = Number(this.props.pixaUsdPrice);
        const pxsUsd = Number(this.props.pxsUsdPrice);
        return Number.isFinite(pxaUsd) && Number.isFinite(pxsUsd) && pxaUsd > 0 && pxsUsd > 0
            ? pxsUsd / pxaUsd
            : 0;
    };

    // Estimate of what the chain's conversion pays: PXS credited at once for
    // PXA → PXS, PXA paid at settlement for PXS → PXA. 0 while the feed is
    // unknown. PXA → PXS goes by the median until the lowest price is read.
    _computeOtherAmount = (amount) => {
        const ratio = this._feedRatio();
        const kind = (this.state.type || "").toUpperCase();
        if (kind !== "SUPRA") {
            const paid = quoteCollateralized(toMillis(amount), this.state._lowestPrice);
            if (paid != null) return paid / 1000;
        }
        if (!(ratio > 0)) return 0;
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

    // What the market pays, when that is far below the witnesses' price.
    _priceWarning = (amount, received) => {
        const ratio = this._feedRatio();
        if (!(ratio > 0)) return "";
        const loss = 1 - received / (this._currency() === "PXA" ? amount / ratio : amount * ratio);
        return loss >= NOTABLE_LOSS
            ? t("components.pixa_wallet_swap_dialog.less_than_at_the_witnesses_price", { percent: formatPercent(loss * 100, 0) })
            : "";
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

    render() {
        const { classes, open, onClose, onConfirm } = this.props;
        const {
            _amount,
            _isDragging,
            _tempPercent,
            _market,
        } = this.state;

        const currency = this._currency();
        const otherCurrency = this._otherCurrency();
        const max = this._currentMax();
        const suspended = this._suspended();
        const onMarket = this._onMarket();
        const orders = this._orders();
        // On the market, as much of the amount asked for as the open orders take.
        const displayAmount = floorTo(orders ? Math.min(_amount, max) : _amount, DECIMALS);
        const displayPercent = Math.round(_isDragging ? _tempPercent : max > 0 ? (displayAmount / max) * 100 : 0);
        const quote = orders ? quoteMarket(orders, toMillis(displayAmount)) : null;
        const otherAmount = onMarket ? (quote ? quote.received / 1000 : 0) : this._computeOtherAmount(displayAmount);
        // Rounded down to the chain's 3 decimals, as the chain does.
        const displayOtherAmount = Number.isFinite(otherAmount)
            ? floorTo(otherAmount, DECIMALS)
            : 0;
        // Worth of the amount received, in the user's reference currency. It sits
        // under "Receive", and for PXA → PXS it is about half the worth of the PXA
        // locked (the other half comes back later). Prices come from the wallet
        // (api.prices) — nothing is hard-coded — and the line is simply not shown
        // while they are unknown.
        const { pixaUsdPrice, pxsUsdPrice, fiatRate, fiatCurrency } = this.props;
        const receiveUnitUsd = Number(otherCurrency === "PXA" ? pixaUsdPrice : pxsUsdPrice);
        const fiatValue = Number.isFinite(receiveUnitUsd) && receiveUnitUsd > 0
            ? formatFiatFromUsd(displayOtherAmount * receiveUnitUsd, fiatRate, fiatCurrency || "USD", 2)
            : null;
        const locale = resolveLocale();
        const noBalance = this._balance() <= 0;
        const amountInvalid = displayAmount <= 0 || displayAmount > max || (onMarket && !quote);
        const warning = quote ? this._priceWarning(displayAmount, displayOtherAmount) : "";
        const notice = [warning, this._shortage()].filter(Boolean).join(" ");
        // Kept while the line folds away.
        if (notice) this._last_notice = notice;
        // Typing more than the maximum gives the maximum. From there the field
        // takes no more: it would show digits that the amount does not have.
        const isAllowed = ({ floatValue }) => !(floatValue > max && displayAmount >= max);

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
                                    inputComponent: NumberFormatCustom,
                                    inputProps: { currency, locale, isAllowed },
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
                                value={formatAmount(displayOtherAmount, otherCurrency, { min: 0, max: DECIMALS })}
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
                            disabled={suspended}
                            onClick={() => this._choose_market(false)}
                            title={t("components.pixa_wallet_swap_dialog.collateralized_conversion")}
                            text={suspended
                                ? t("components.pixa_wallet_swap_dialog.suspended_the_pxs_supply_is_above", {
                                    limit: formatPercent(supplyLimitOf(this.state._globalProps || this.props.globalProps), 0),
                                })
                                : currency === "PXA"
                                    ? t("components.pixa_wallet_swap_dialog.half_of_the_pxa_is_converted_at")
                                    : t("components.pixa_wallet_swap_dialog.no_fee_the_pxs_leaves_your_balance")}
                        />
                        <MethodCard
                            classes={classes}
                            checked={onMarket}
                            onClick={() => this._choose_market(true)}
                            title={t("components.pixa_wallet_swap_dialog.market_conversion")}
                            text={t("components.pixa_wallet_swap_dialog.sold_at_once_to_the_best_offers", {
                                otherCurrency: otherCurrency
                            })}
                        />
                    </div>
                    <Collapse in={onMarket} mountOnEnter unmountOnExit>
                        <WalletMarket market={_market} currency={currency} amount={toMillis(displayAmount)} />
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
                                    onClick={() => onConfirm?.(displayAmount, currency, quote && {
                                        received: quote.received / 1000,
                                        minimum: quote.minimum / 1000,
                                        warning,
                                    })}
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