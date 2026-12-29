import * as React from "preact/compat";

import withStyles from "@material-ui/core/styles/withStyles";
import Typography from "@material-ui/core/Typography";
import Button from "@material-ui/core/Button";
import Checkbox from "@material-ui/core/Checkbox";
import TextField from "@material-ui/core/TextField";
import CircularProgress from "@material-ui/core/CircularProgress";

import { t, tk, tx, getLocaleCode } from "../utils/text";
import { withLanguage } from "../utils/withLanguage";

// ──────────────────────────────────────────────────────────────
// The two blacklists of a witness (chain hardfork 32)
//
// Every witness names accounts on two lists of its own: no transfers, no
// votes. The chain restricts an account while 17 of the 21 witnesses that
// count name it on the same list. This panel shows a witness, side by side,
// what it names itself (the checkboxes) and what the others name (the
// figures), so that joining the others is one tick. Nothing is sent before
// "Publish": the ticks are a draft until then.
//
// It stays out of sight for everybody but witnesses, and for them as well
// until the hardfork is in force (api.witnesses.getBlacklists answers null).
// ──────────────────────────────────────────────────────────────

const LISTS = ["transfer", "vote"];
const ROWS_STEP = 50;                // a witness can name 5,000 accounts per list
const SPINNER_STYLE = { marginRight: 8, color: "inherit" };
const SHRINK_LABEL = { shrink: true };
const NOT_NAMED = Object.freeze({ listed: false, count: 0, restricted: false, ends: null });
const NEW_ROW = Object.freeze({ transfer: NOT_NAMED, vote: NOT_NAMED });

const styles = () => ({
    panel: {
        marginTop: "32px",
        marginBottom: "32px",
        padding: "20px",
        borderRadius: "16px",
        backgroundColor: "#101010"
    },
    title: {
        fontSize: "18px",
        fontWeight: 600,
        color: "#fff",
        fontFamily: "'Industry Book'",
        marginBottom: "8px"
    },
    description: {
        fontSize: "14px",
        color: "#888",
        fontFamily: "'Normative Pro'",
        marginBottom: "16px"
    },
    addRow: {
        display: "flex",
        alignItems: "center",
        gap: "12px",
        margin: "8px 0px 16px 0px",
        "& > button": {
            flexShrink: 0
        }
    },
    tableWrapper: {
        maxHeight: "420px",
        overflow: "auto",
        overscrollBehavior: "contain",
        borderRadius: "8px"
    },
    table: {
        width: "100%",
        tableLayout: "fixed",        // both lists stay in view on a phone
        borderCollapse: "collapse",
        fontSize: "14px",
        "& th": {
            position: "sticky",
            top: 0,
            zIndex: 1,
            padding: "8px",
            textAlign: "left",
            overflowWrap: "anywhere",
            hyphens: "auto",
            fontFamily: "'Industry Book'",
            fontWeight: 600,
            backgroundColor: "#191919"
        },
        "& td": {
            padding: "2px 8px",
            borderBottom: "1px solid #ffffff12"
        },
        "& tr:last-child > td": {
            borderBottom: 0
        }
    },
    account: {
        fontFamily: "'Geist Mono'",
        overflowWrap: "anywhere"
    },
    cell: {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "0px 6px"
    },
    checkbox: {
        padding: "8px 8px 8px 0px",
        "&.Mui-checked": {
            color: "#ffffff"         // the theme's tick is dark grey, on this black
        }
    },
    count: {
        fontSize: "12px",
        fontFamily: "'Geist Mono'",
        color: "#999",
        whiteSpace: "nowrap"
    },
    // The same pill as the "producing now" of the witness table.
    restricted: {
        padding: "1px 6px",
        borderRadius: "8px",
        backgroundColor: "#ffffff",
        color: "#000000",
        fontSize: "10px",
        lineHeight: "16px",
        fontFamily: "'Geist Mono'",
        fontWeight: "bold",
        letterSpacing: "0.5px",
        overflowWrap: "anywhere"
    },
    empty: {
        padding: "24px !important",
        textAlign: "center",
        color: "#777",
        fontFamily: "'Normative Pro'"
    },
    message: {
        marginTop: "12px",
        padding: "8px 12px",
        borderRadius: "8px",
        backgroundColor: "#1a1a1a",
        color: "#bbb",
        border: "1px solid #ffffff1f",
        fontSize: "12px",
        fontFamily: "'Geist Mono'",
        overflowWrap: "anywhere"
    },
    footer: {
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        flexWrap: "wrap",
        gap: "12px",
        marginTop: "16px"
    },
    summary: {
        marginRight: "auto",
        fontSize: "12px",
        fontFamily: "'Geist Mono'",
        color: "#999"
    }
});

const formatEnd = (iso) => new Date(`${String(iso).replace(/Z$/, "")}Z`)
    .toLocaleDateString(getLocaleCode(), { dateStyle: "medium" });

const RETRY_MS = 5000;               // a node that was busy is asked again
const WAIT_MS = 60000;               // and so is one that waits for the hardfork

const EMPTY_DRAFT = Object.freeze({ transfer: new Map(), vote: new Map() });

/** What the draft changes: a tick the chain has already is none. Per list, Map<name, true | false>. */
const changesOf = (draft, rows) => {
    const known = new Map(rows.map(row => [row.account, row]));
    const changes = {};
    for (const list of LISTS) {
        changes[list] = new Map([...draft[list]]
            .filter(([name, checked]) => (known.get(name) || NEW_ROW)[list].listed !== checked));
    }
    return changes;
};

/** The data with the published changes in it, until the node is read again. */
const withPublished = (data, changes) => {
    const rows = new Map(data.rows.map(row => [row.account, row]));
    for (const list of LISTS) {
        const { add, remove } = changes[list];
        for (const [names, listed] of [[add, true], [remove, false]]) {
            for (const name of names) {
                const row = rows.get(name) || { ...NEW_ROW, account: name };
                rows.set(name, { ...row, [list]: { ...row[list], listed } });
            }
        }
    }
    return { ...data, rows: [...rows.values()] };
};

class WitnessBlacklistPanel extends React.PureComponent {
    constructor(props) {
        super(props);
        this.state = {
            _data: null,             // api.witnesses.getBlacklists(), null: nothing to show
            _draft: EMPTY_DRAFT,     // per list, Map<name, ticked> of what was ticked or unticked
            _added: [],              // names typed in, shown first
            _input: "",
            _shown: ROWS_STEP,
            _adding: false,
            _broadcasting: false,
            _message: ""             // "", an error text, or a tk() descriptor (tx() at render)
        };
        this._mounted = false;
        this._gen = 0;
        this._retry = null;
    }

    componentDidMount() {
        this._mounted = true;
        this._load();
    }

    componentWillUnmount() {
        this._mounted = false;
        clearTimeout(this._retry);
    }

    _load = async () => {
        const { api, account } = this.props;
        const gen = ++this._gen;
        clearTimeout(this._retry);
        if (typeof api?.witnesses?.getBlacklists !== "function") return;
        try {
            const data = await api.witnesses.getBlacklists(account);
            if (!this._mounted || gen !== this._gen) return;
            if (data) this.setState({ _data: data });
            // Not in force yet: this page may be open when it starts.
            else this._retry = setTimeout(this._load, WAIT_MS);
        } catch (e) {
            // What is on screen stays until the node answers.
            console.warn("[WitnessBlacklistPanel] reading the lists failed:", e?.message);
            if (this._mounted && gen === this._gen) this._retry = setTimeout(this._load, RETRY_MS);
        }
    }

    /** The draft with `names` ticked or not on `lists`. */
    _draftWith = (state, names, lists, checked) => {
        const draft = { ...state._draft };
        for (const list of lists) {
            draft[list] = new Map([...draft[list], ...names.map(name => [name, checked])]);
        }
        return draft;
    }

    _handleInput = (e) => {
        this.setState({ _input: e.target.value, _message: "" });
    }

    _handleInputKey = (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            this._handleAdd();
        }
    }

    // Typed names go on both lists; one tick less takes them off either.
    _handleAdd = async () => {
        const { api } = this.props;
        const { _input, _adding } = this.state;
        if (_adding || !_input.trim()) return;
        this.setState({ _adding: true, _message: "" });
        try {
            const { names, unknown } = await api.witnesses.resolveAccountNames(_input);
            if (!this._mounted) return;
            this.setState((state) => ({
                _adding: false,
                _draft: this._draftWith(state, names, LISTS, true),
                _added: [...names, ...state._added.filter(name => !names.includes(name))],
                // What was not found stays in the field, to be corrected.
                _input: unknown.join(", "),
                _message: unknown.length === 0 ? "" : tk("components.witness_blacklist_panel.no_such_account", {
                    names: unknown.map(name => `@${name}`).join(", ")
                })
            }));
        } catch (e) {
            console.warn("[WitnessBlacklistPanel] account lookup failed:", e?.message);
            if (this._mounted) this.setState({ _adding: false, _message: e?.message || tk("components.gdvmwitnesses.broadcast_failed") });
        }
    }

    _handleToggle = (list, name, checked) => {
        this.setState((state) => ({ _draft: this._draftWith(state, [name], [list], checked), _message: "" }));
    }

    _handleShowMore = () => {
        this.setState((state) => ({ _shown: state._shown + ROWS_STEP }));
    }

    _handlePublish = async () => {
        const { api, account } = this.props;
        const { _data, _draft, _broadcasting } = this.state;
        if (_broadcasting) return;
        const drafted = changesOf(_draft, _data.rows);
        const changes = {};
        for (const list of LISTS) {
            const names = [...drafted[list].keys()];
            changes[list] = {
                add: names.filter(name => drafted[list].get(name)),
                remove: names.filter(name => !drafted[list].get(name))
            };
        }
        this.setState({ _broadcasting: true, _message: "" });
        try {
            await api.broadcast.witnessBlacklists(account, changes).catch((e) => {
                // The node has this very transaction already: only its first answer got lost.
                if (!/duplicate transaction/i.test(e?.message)) throw e;
            });
            if (!this._mounted) return;
            this.setState((state) => ({
                _broadcasting: false,
                _data: withPublished(state._data, changes),
                _draft: EMPTY_DRAFT,
                _added: [],
                _message: tk("components.witness_blacklist_panel.published")
            }));
        } catch (e) {
            console.warn("[WitnessBlacklistPanel] publishing failed:", e?.message);
            if (!this._mounted) return;
            this.setState({
                _broadcasting: false,
                // The prompt for the key was closed: nothing to say.
                _message: e?.code === "KEY_NOT_FOUND" ? "" : e?.message || tk("components.gdvmwitnesses.broadcast_failed")
            });
        }
        // After an error as well: a transaction without any answer may still be in a block.
        this._load();
    }

    _renderCell = (list, name, cell) => {
        const { classes } = this.props;
        const { _data, _draft, _broadcasting } = this.state;
        const drafted = _draft[list].get(name);
        return (
            <td key={list}>
                <div className={classes.cell}>
                    <Checkbox
                        className={classes.checkbox}
                        checked={drafted === undefined ? cell.listed : drafted}
                        disabled={_broadcasting}
                        onChange={(_e, checked) => this._handleToggle(list, name, checked)}
                        inputProps={{ "aria-label": `@${name}: ${t(`components.witness_blacklist_panel.no_${list}s`)}` }}
                    />
                    <span className={classes.count}>
                        {cell.count} / {_data.witnesses.length}
                    </span>
                    {cell.restricted ? (
                        <span className={classes.restricted}>
                            {cell.ends
                                ? t("components.witness_blacklist_panel.restricted_until", { date: formatEnd(cell.ends) })
                                : t("components.witness_blacklist_panel.restricted")}
                        </span>
                    ) : null}
                </div>
            </td>
        );
    }

    render() {
        const { classes, account } = this.props;
        const { _data, _draft, _added, _input, _shown, _adding, _broadcasting, _message } = this.state;
        if (!_data) return null;

        const known = new Map(_data.rows.map(row => [row.account, row]));
        const drafted = changesOf(_draft, _data.rows);
        // Every name that would be published has a row, also when nobody names it any more.
        const first = new Set([
            ..._added,
            ...LISTS.flatMap(list => [...drafted[list].keys()]).filter(name => !known.has(name))
        ]);
        const rows = [
            ...[...first].map(name => known.get(name) || { ...NEW_ROW, account: name }),
            ..._data.rows.filter(row => !first.has(row.account))
        ];
        const total = _data.witnesses.length;
        const changes = LISTS.flatMap(list => [...drafted[list].values()]);
        const additions = changes.filter(Boolean).length;

        return (
            <div className={classes.panel}>
                <Typography className={classes.title}>
                    {t("components.witness_blacklist_panel.title")}
                </Typography>
                <Typography className={classes.description}>
                    {t("components.witness_blacklist_panel.description", { required: _data.required, total })}
                </Typography>
                {_data.witnesses.includes(account) ? null : (
                    <Typography className={classes.description}>
                        {t("components.witness_blacklist_panel.does_not_count", { total })}
                    </Typography>
                )}
                <div className={classes.addRow}>
                    <TextField
                        id="witness-blacklist-names"
                        label={t("components.witness_blacklist_panel.account_names")}
                        placeholder="@username, @username"
                        variant="outlined"
                        fullWidth
                        value={_input}
                        onChange={this._handleInput}
                        onKeyDown={this._handleInputKey}
                        disabled={_broadcasting}
                        inputProps={{ readOnly: _adding }}
                        InputLabelProps={SHRINK_LABEL}
                    />
                    <Button
                        variant="outlined"
                        onClick={this._handleAdd}
                        disabled={_adding || _broadcasting || !_input.trim()}
                    >
                        {t("components.witness_blacklist_panel.add")}
                    </Button>
                </div>
                <div className={classes.tableWrapper}>
                    <table className={classes.table}>
                        <thead>
                        <tr>
                            <th>{t("components.witness_blacklist_panel.account")}</th>
                            <th>{t("components.witness_blacklist_panel.no_transfers")}</th>
                            <th>{t("components.witness_blacklist_panel.no_votes")}</th>
                        </tr>
                        </thead>
                        <tbody>
                        {rows.length === 0 ? (
                            <tr>
                                <td colSpan={3} className={classes.empty}>
                                    {t("components.witness_blacklist_panel.nobody_named")}
                                </td>
                            </tr>
                        ) : rows.slice(0, _shown).map(row => (
                            <tr key={row.account}>
                                <td className={classes.account}>@{row.account}</td>
                                {LISTS.map(list => this._renderCell(list, row.account, row[list]))}
                            </tr>
                        ))}
                        </tbody>
                    </table>
                </div>
                {rows.length > _shown ? (
                    <Button size="small" onClick={this._handleShowMore}>
                        {t("components.witness_blacklist_panel.show_more")}
                    </Button>
                ) : null}
                {_message ? <div className={classes.message}>{tx(_message)}</div> : null}
                <div className={classes.footer}>
                    {changes.length ? (
                        <span className={classes.summary}>
                            +{additions} −{changes.length - additions}
                        </span>
                    ) : null}
                    <Button
                        variant="contained"
                        onClick={this._handlePublish}
                        disabled={_adding || _broadcasting || changes.length === 0}
                    >
                        {_broadcasting ? (
                            <>
                                <CircularProgress size={16} style={SPINNER_STYLE} />
                                {t("words.broadcasting")}
                            </>
                        ) : t("components.witness_blacklist_panel.publish")}
                    </Button>
                </div>
            </div>
        );
    }
}

export default withLanguage(withStyles(styles)(WitnessBlacklistPanel));
