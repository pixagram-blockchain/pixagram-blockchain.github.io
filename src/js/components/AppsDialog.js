import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Dialog from "@material-ui/core/Dialog";
import DialogTitle from "@material-ui/core/DialogTitle";
import DialogContent from "@material-ui/core/DialogContent";
import Typography from "@material-ui/core/Typography";
import IconButton from "@material-ui/core/IconButton";
import ButtonBase from "@material-ui/core/ButtonBase";
import CloseRounded from "@material-ui/icons/CloseRounded";
import { t } from "../utils/text";
import { withLanguage } from "../utils/withLanguage";
// The exchange picker's tiles, look and list: the Exchanges section below is
// that very list, so the wallet's Trade dialog and this one never disagree.
import { EXCHANGES, styles as exchangeStyles, safeHref, monogram } from "./PixaWalletExchangesDialog";

// The ecosystem's apps and games. Same entry shape as EXCHANGES (id, name,
// url, logo, caption — see PixaWalletExchangesDialog): without a logo a tile
// shows a monogram of the name, without a url it renders dimmed and
// non-clickable.
export const APPS = [
    {
        id: "pixagram",
        name: "Pixagram.com",
        url: "https://pixagram.com",
        caption: "User Front-End"
    },
    {
        id: "pixa",
        name: "Pixa.org",
        url: "https://pixa.org",
        caption: "Developer Documentation"
    },
    {
        id: "pixtopia",
        name: "Pixtopia.net",
        url: "https://pixtopia.net",
        caption: "User Front-End"
    },
];

export const GAMES = [
    {
        id: "pixa_quest",
        name: "Pixa Quest",
        url: "https://pixa.quest",
        caption: "Born to quest"
    },
    {
        id: "pixholm",
        name: "PixHolm",
        url: "https://pixtopia.net/pixholm",
        caption: "Build a city"
    },
    {
        id: "gosole",
        name: "GoSole",
        url: "https://gosole.vercel.app/",
        caption: "Run to earn"
    },
];

// The dialog's sections, in order. `titleKey` is the heading's text key;
// `items` can be replaced at render time through the prop of the same id
// (`apps`, `games`, `exchanges`). A section with nothing in it is left out.
export const SECTIONS = [
    { id: "apps", titleKey: "components.apps_dialog.apps", items: APPS },
    { id: "games", titleKey: "components.apps_dialog.games", items: GAMES },
    { id: "exchanges", titleKey: "components.apps_dialog.exchanges", items: EXCHANGES },
];

// The exchange picker's styles, plus a heading above each section's grid.
const styles = theme => ({
    ...exchangeStyles(theme),
    section: {
        "& + &": {
            marginTop: 24,
            [theme.breakpoints.down("xs")]: {
                marginTop: 20,
            },
        },
    },
    sectionTitle: {
        margin: "0px 0px 10px 4px",
        color: "#999999",
        fontWeight: 600,
        letterSpacing: "0.08em",
        textTransform: "uppercase",
    },
});

class AppsDialog extends React.Component {

    _render_logo = (item) => {
        const { classes } = this.props;
        const { logo, name } = item;
        if (typeof logo === "string" && logo.length) {
            return <img src={logo} alt="" loading="lazy" draggable={false} className={classes.logoImage}/>;
        }
        if (logo) {
            const Logo = logo;
            return <Logo className={classes.logoSvg}/>;
        }
        return <span className={classes.monogram} aria-hidden="true">{monogram(name)}</span>;
    };

    _render_tile = (item, index) => {
        const { classes } = this.props;
        const key = item.id || item.name || index;
        const href = safeHref(item.url);
        const body = (
            <React.Fragment>
                <span className={classes.logo}>{this._render_logo(item)}</span>
                <span className={classes.label}>
                    <Typography component="span" variant="body2" className={classes.name}>{item.name}</Typography>
                    {item.caption ? <Typography component="span" variant="caption" className={classes.caption}>{item.caption}</Typography> : null}
                </span>
            </React.Fragment>
        );

        if (!href) {
            return <div key={key} className={`${classes.tile} ${classes.tileInactive}`}>{body}</div>;
        }

        return (
            <ButtonBase
                key={key}
                component="a"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className={classes.tile}
                focusRipple
            >
                {body}
            </ButtonBase>
        );
    };

    _render_section = (section) => {
        const { classes } = this.props;
        const items = Array.isArray(this.props[section.id]) ? this.props[section.id] : section.items;
        if (!items.length) return null;
        const headingId = `apps-dialog-section-${section.id}`;
        return (
            <section key={section.id} className={classes.section} aria-labelledby={headingId}>
                <Typography id={headingId} component="h3" variant="caption" className={classes.sectionTitle}>{t(section.titleKey)}</Typography>
                <div className={classes.grid}>
                    {items.map(this._render_tile)}
                </div>
            </section>
        );
    };

    render() {
        const { classes, open, onClose } = this.props;

        return (
            <Dialog
                open={Boolean(open)}
                onClose={onClose}
                maxWidth="sm"
                fullWidth
                PaperProps={{className: classes.paper}}
                aria-labelledby="apps-dialog-title"
            >
                <DialogTitle disableTypography className={classes.title}>
                    <Typography id="apps-dialog-title" component="h2" variant="h5" className={classes.heading}>{t("components.apps_dialog.title")}</Typography>
                    <Typography component="p" variant="body2" className={classes.subtitle}>{t("components.apps_dialog.subtitle")}</Typography>
                    <IconButton onClick={onClose} size="small" className={classes.closeButton} aria-label={t("words.close")}><CloseRounded/></IconButton>
                </DialogTitle>
                <DialogContent className={classes.content}>
                    {SECTIONS.map(this._render_section)}
                </DialogContent>
            </Dialog>
        );
    }
}

export default withLanguage(withStyles(styles)(AppsDialog));
