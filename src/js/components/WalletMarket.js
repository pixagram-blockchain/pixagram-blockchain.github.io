import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import List from "@material-ui/core/List";
import ListItem from "@material-ui/core/ListItem";
import ListItemText from "@material-ui/core/ListItemText";
import CallMadeRounded from "@material-ui/icons/CallMadeRounded";
import CallReceivedRounded from "@material-ui/icons/CallReceivedRounded";

import { ResponsiveContainer } from "recharts/lib/component/ResponsiveContainer";
import { AreaChart } from "recharts/lib/chart/AreaChart";
import { Area } from "recharts/lib/cartesian/Area";
import { XAxis } from "recharts/lib/cartesian/XAxis";
import { YAxis } from "recharts/lib/cartesian/YAxis";
import { CartesianGrid } from "recharts/lib/cartesian/CartesianGrid";
import { ReferenceDot } from "recharts/lib/cartesian/ReferenceDot";
import { Tooltip } from "recharts/lib/component/Tooltip";

import {
    ACTIVE_DOT, AXIS, CURSOR, GRID, SERIES,
    ChartTip, Empty, Skeleton, niceScale, tickFormat, useWidth,
} from "./GDTowerKit";
import useLiveTimeAgo from "../hooks/useLiveTimeAgo";
import { t, useLanguage } from "../utils/text";
import { NBSP, formatAmount, formatCompact, formatDateTime, formatNumber, formatPercent, parseChainDate } from "../utils/numberFormat";
import { depthOf, ordersFor, priceDecimals, quoteMarket, withOffer } from "../utils/market";

/* ════════════════════════════════════════════════════════════════════════
 * WalletMarket — the chain's PXA/PXS market, in the convert dialog once
 * "Market conversion" is chosen (PixaWalletSwapDialog):
 *
 *   · the figures: last price, 24 h volume, bid, ask and spread;
 *   · the open orders as a "V": the buy orders come down on the left, the
 *     sell orders go up on the right. A dot shows how far into them the
 *     conversion being prepared would go, and where an offer would wait;
 *   · the latest trades, a few in sight, the others by scrolling.
 *
 * Prices are PXS for one PXA. It only draws: the dialog reads the market and
 * hands it over as { book, ticker, trades } (utils/market), null until the
 * first answer. A part that could not be read is null.
 * ════════════════════════════════════════════════════════════════════════ */

const K = "components.wallet_market.";

// Under this width (a phone) the "V" has room for short figures only: no price
// at the ends of its arms, and rounded totals.
const NARROW = 380;

const styles = (theme) => ({
    figures: {
        display: "grid",
        gridTemplateColumns: "repeat(5, auto)",
        justifyContent: "space-between",
        gap: "12px 8px",
        margin: 0,
        padding: "14px 16px",
        borderRadius: 16,
        backgroundColor: "#101010",
        [theme.breakpoints.down("xs")]: { gridTemplateColumns: "repeat(2, minmax(0, 1fr))", justifyContent: "stretch" },
    },
    label: {
        fontSize: 11,
        lineHeight: "16px",
        color: "#888",
        fontFamily: "'Industry Book', 'Normative Pro', sans-serif",
        textTransform: "uppercase",
        letterSpacing: "0.5px",
    },
    value: {
        margin: 0,
        fontSize: 14,
        lineHeight: "20px",
        fontWeight: 600,
        color: "#fff",
        fontFamily: "'Geist Mono', monospace",
        whiteSpace: "nowrap",
        "& small": { marginLeft: 4, fontSize: 11, fontWeight: 400, color: "#666" },
    },
    legend: {
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "space-between",
        gap: "4px 16px",
        margin: "20px 4px 8px 4px",
        fontSize: 12,
        lineHeight: "16px",
        color: "#888",
        fontFamily: "'Normative Pro'",
        "& > span": { display: "inline-flex", alignItems: "center", gap: 6 },
        "& i": { width: 10, height: 10, borderRadius: 3, flex: "0 0 auto" },
        "& b": { fontWeight: 500, color: "#ccc" },
    },
    chart: { width: "100%", height: 168 },
    trades: {
        margin: "20px 4px 4px 4px",
    },
    // Three rows and a half: what is cut says that there is more.
    list: {
        maxHeight: 176,
        overflowY: "auto",
        padding: 0,
        borderRadius: 12,
        "&:focus-visible": { outline: "2px solid #555", outlineOffset: 2 },
    },
    trade: {
        minHeight: 50,
        padding: "4px 8px",
        gap: 12,
        borderRadius: 12,
        "&:hover": { backgroundColor: "#101010" },
        [theme.breakpoints.down("xs")]: { padding: 4, gap: 8 },
    },
    side: {
        flex: "0 0 auto",
        width: 32,
        height: 32,
        borderRadius: "50%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "#9a9a9a",
        backgroundColor: "rgba(255,255,255,0.07)",
        "& svg": { fontSize: 16 },
        // The arrow between the amounts says it, too.
        [theme.breakpoints.down("xs")]: { display: "none" },
    },
    amounts: {
        margin: 0,
        "& .MuiListItemText-primary": {
            fontSize: 14,
            lineHeight: "20px",
            color: "#e8e8e8",
            [theme.breakpoints.down("xs")]: { fontSize: 13 },
        },
        "& .MuiListItemText-secondary": { fontSize: 12, lineHeight: "16px", color: "#6f6f6f" },
    },
    price: {
        flex: "0 0 auto",
        fontSize: 13,
        color: "#ccc",
        fontFamily: "'Geist Mono', monospace",
        fontVariantNumeric: "tabular-nums",
        [theme.breakpoints.down("xs")]: { fontSize: 12 },
    },
});

const AS_NEEDED = { min: 0, max: 3 };

const priceText = (price) => (price > 0 ? formatNumber(price, priceDecimals(price)) : "–");
/** Thousandths as an amount: "0.234 PXA", and "67,632 PXA" when the thousandths say nothing. */
const amountText = (millis, symbol) => formatAmount(millis / 1000, symbol, millis >= 1e6 ? 0 : AS_NEEDED);

const Figure = ({ classes, label, value, unit }) => (
    <div>
        <dt className={classes.label}>{label}</dt>
        <dd className={classes.value}>{value}{unit && value !== "–" ? <small>{unit}</small> : null}</dd>
    </div>
);

const Figures = ({ classes, ticker }) => {
    const { last = null, volume = null, bid = null, ask = null, spread = null } = ticker || {};
    return (
        <dl className={classes.figures}>
            <Figure classes={classes} label={t(K + "last_price")} value={priceText(last)} unit="PXS" />
            <Figure classes={classes} label={t(K + "volume_24h")} value={volume == null ? "–" : formatNumber(volume / 1000, volume >= 1e6 ? 0 : AS_NEEDED)} unit="PXA" />
            <Figure classes={classes} label={t(K + "bid")} value={priceText(bid)} unit="PXS" />
            <Figure classes={classes} label={t(K + "ask")} value={priceText(ask)} unit="PXS" />
            <Figure classes={classes} label={t(K + "spread")} value={spread == null ? "–" : formatPercent(spread * 100, 1)} />
        </dl>
    );
};

// ── The "V" ────────────────────────────────────────────────────────────────

const OrderTip = (props) => {
    const point = props.payload && props.payload[0] && props.payload[0].payload;
    if (!point || point.edge) return null;
    return (
        <ChartTip
            {...props}
            labelFormatter={() => priceText(point.price) + NBSP + "PXS"}
            valueFormatter={() => `${amountText(point.pxa, "PXA")} · ${amountText(point.pxs, "PXS")}`}
        />
    );
};

const Orders = React.memo(function Orders({ classes, book, currency, amount, offer }) {
    useLanguage();
    const [ref, width] = useWidth();
    const current = React.useMemo(() => depthOf(book), [book]);
    const [depth, waiting] = React.useMemo(() => {
        if (!offer || !offer.waits) return [current, null];
        const { book: drawn, order } = withOffer(book, currency, amount, offer.wanted, offer);
        const shown = depthOf(drawn);
        return [shown, shown.place(order)];
    }, [current, book, currency, amount, offer]);
    const rows = React.useMemo(() => depth.points.map((point) => {
        const pxa = point.bid != null ? point.bid : point.ask;
        return { ...point, pxa, [point.bid != null ? "bid" : "ask"]: pxa / 1000 };
    }), [depth]);

    const { total } = current;
    const names = { bid: t(K + "buy_orders"), ask: t(K + "sell_orders") };
    if (!rows.length) return <Empty>{t(K + "no_open_orders")}</Empty>;

    // The dots: the last order that is used now, at what is converted by then,
    // and the offer that waits.
    const now = offer || quoteMarket(ordersFor(book, currency), amount);
    const used = now && now.worst && depth.place(now.worst);
    const dots = [
        used && { x: used.x, y: currency === "PXS" ? now.received : offer ? offer.sold : amount },
        waiting && { x: waiting.x, y: waiting.height },
    ].filter(Boolean);
    const scale = niceScale(0, Math.max(depth.total.bid, depth.total.ask) / 1000, 4);
    const narrow = width > 0 && width < NARROW;
    const ticks = depth.ticks.filter((tick) => !narrow || Math.abs(tick.x) < 1);
    const priceTick = ({ x, y, payload }) => {
        const tick = ticks.find((one) => one.x === payload.value);
        // Inwards at the ends, away from the middle at the foot of an arm.
        const start = tick.x === -1 || (tick.x > 0 && tick.x < 1);
        return <text x={x} y={y + 8} textAnchor={start ? "start" : "end"} {...AXIS.tick}>{priceText(tick.price)}</text>;
    };

    const sum = (millis) => (narrow && millis >= 1e6 ? formatCompact(millis / 1000) + NBSP + "PXA" : amountText(millis, "PXA"));

    return (
        <React.Fragment>
            <div className={classes.legend}>
                <span><i style={{ backgroundColor: SERIES[0].fill }} />{names.bid} <b>{sum(total.bid)}</b></span>
                {dots.length ? (
                    <span style={narrow ? { order: 1 } : undefined}>
                        <i style={{ backgroundColor: ACTIVE_DOT.fill, borderRadius: "50%" }} />{t(K + "your_conversion")}
                    </span>
                ) : null}
                <span><i style={{ backgroundColor: SERIES[1].fill }} />{names.ask} <b>{sum(total.ask)}</b></span>
            </div>
            <div
                ref={ref}
                className={classes.chart}
                role="img"
                aria-label={`${names.bid}: ${amountText(total.bid, "PXA")}. ${names.ask}: ${amountText(total.ask, "PXA")}.`}
            >
                <ResponsiveContainer>
                    <AreaChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
                        <CartesianGrid {...GRID} />
                        <XAxis type="number" dataKey="x" domain={[-1, 1]} ticks={ticks.map((tick) => tick.x)} interval={0} {...AXIS} tick={priceTick} />
                        <YAxis {...AXIS} width={48} domain={scale.domain} ticks={scale.ticks} tickFormatter={tickFormat(scale.step)} />
                        <Tooltip cursor={CURSOR} content={<OrderTip />} />
                        <Area type="stepBefore" dataKey="bid" name={names.bid} stroke={SERIES[0].stroke} strokeWidth={2} fill={SERIES[0].fill} fillOpacity={0.14} dot={false} activeDot={ACTIVE_DOT} isAnimationActive={false} />
                        <Area type="stepAfter" dataKey="ask" name={names.ask} stroke={SERIES[1].stroke} strokeWidth={2} fill={SERIES[1].fill} fillOpacity={0.14} dot={false} activeDot={ACTIVE_DOT} isAnimationActive={false} />
                        {dots.map((dot) => <ReferenceDot key={dot.x} x={dot.x} y={dot.y / 1000} {...ACTIVE_DOT} r={6} isFront />)}
                    </AreaChart>
                </ResponsiveContainer>
            </div>
        </React.Fragment>
    );
});

// ── Trades ─────────────────────────────────────────────────────────────────

const Trade = ({ classes, trade }) => {
    const date = parseChainDate(trade.date);
    const ago = useLiveTimeAgo(date);
    const pxa = formatAmount(trade.pxa / 1000, "PXA", AS_NEEDED);
    const pxs = formatAmount(trade.pxs / 1000, "PXS", AS_NEEDED);
    const Icon = trade.sold ? CallReceivedRounded : CallMadeRounded;    // the way it pushes the price
    return (
        <ListItem className={classes.trade}>
            <span className={classes.side} aria-hidden="true"><Icon /></span>
            <ListItemText
                className={classes.amounts}
                primary={trade.sold ? `${pxa} → ${pxs}` : `${pxs} → ${pxa}`}
                secondary={<span title={formatDateTime(date)}>{ago}</span>}
            />
            <span className={classes.price}>{priceText(trade.price)}</span>
        </ListItem>
    );
};

const Trades = React.memo(function Trades({ classes, trades }) {
    useLanguage();
    return (
        <React.Fragment>
            <div className={`${classes.label} ${classes.trades}`}>{t(K + "latest_trades")}</div>
            {trades.length ? (
                <List className={classes.list} tabIndex={0} aria-label={t(K + "latest_trades")}>
                    {trades.map((trade, i) => <Trade key={i} classes={classes} trade={trade} />)}
                </List>
            ) : <Empty>{t(K + "no_trades_yet")}</Empty>}
        </React.Fragment>
    );
});

/**
 * @param {object} props
 * @param {{book: ?object, ticker: ?object, trades: ?Array}|null} props.market - as read by the dialog
 * @param {"PXA"|"PXS"} props.currency - what is being converted
 * @param {number} props.amount - how much of it, in thousandths
 * @param {object} [props.offer] - at a price of one's own: { wanted } and what quoteOffer answers
 */
function WalletMarket({ classes, market, currency, amount, offer }) {
    useLanguage();
    if (!market) return <Skeleton height={400} />;
    if (!market.book) return <Empty>{t(K + "the_market_cannot_be_read")}</Empty>;
    return (
        <div>
            <Figures classes={classes} ticker={market.ticker} />
            <Orders classes={classes} book={market.book} currency={currency} amount={amount} offer={offer} />
            {market.trades ? <Trades classes={classes} trades={market.trades} /> : null}
        </div>
    );
}

export default React.memo(withStyles(styles)(WalletMarket));
