"use strict";
import React, { Suspense } from "react";
import JSLoader from "../utils/JSLoader";
import withStyles from "@material-ui/core/styles/withStyles";
import Slide from '@material-ui/core/Slide';
import Snackbar from "@material-ui/core/Snackbar";
import IconButton from "@material-ui/core/IconButton";
import ListItemText from "@material-ui/core/ListItemText";
import CloseIcon from "@material-ui/icons/Close";
import List from "@material-ui/core/List";
import ListItem from "@material-ui/core/ListItem";
import Badge from "@material-ui/core/Badge";

import dispatcher from "../dispatcher";
import actions from "../actions/utils";

import Feed from "./Feed";
const {POSTS} = React.lazy(() => import("../data/posts"));
import api from "../utils/api";
import { update_meta_title } from "../utils/meta-tags";
import {PAGE_ROUTES, UTC_OFFSET_PER_COUNTRIES} from "../utils/constants";
import WalletDialog from "../components/WalletDialog";
import SettingsDialog from "../components/SettingsDialog";
import Message from "@material-ui/icons/Message";
import AccountBalanceWallet from "@material-ui/icons/AccountBalanceWallet";
import Notifications from "@material-ui/icons/Notifications";
import Settings from "@material-ui/icons/Settings";
import {Fab} from "@material-ui/core";
import PhotoCameraRounded from "@material-ui/icons/PhotoCameraRounded";

const styles = theme => ({
    root: {
        contain: "size paint style layout",
        overflow: "hidden",
        height: "100%",
        width: "100%",
        backgroundColor: theme.palette.primary.dark,
        color: theme.palette.primary.contrastText
    },
    toolbar: {
        userSelect: "none",
        width: "100%",
        height: 96,
        [theme.breakpoints.down("sm")]: {
            display: "none"
        },
    },
    toolbarImage: {
        margin: 12,
        width: 64,
        height: 64,
        cursor: "pointer"
    },
    toolbarTitle: {
        fontSize: "24px !important",
        margin: 16,
        lineHeight: "96px",
        height: "96px",
        verticalAlign: "top",
        cursor: "pointer"
    },
    menuProfileImage: {
        borderRadius: "24px",
        margin: "16px 8px 8px 24px",
        width: 160,
        height: 160,
        cursor: "pointer"
    },
    menuProfileTextContainer: {
        position: "relative"
    },
    menuProfileText: {
        marginLeft: 24,
        fontSize: "24px !important",
        cursor: "pointer"
    },
    editButton: {
        marginRight: 24,
        position: "absolute",
        right: 0,
        top: -8,
        color: "#666"
    },
    menuLine: {
        margin: "16px 24px 16px 24px",
        height: 4,
        width: "calc(100% - 48px)",
        borderRadius: "2px",
        background: "#212121"
    },
    menuLeft: {
        position: "relative",
        userSelect: "none",
        width: 284,
        height: "calc(100% - 96px)",
        [theme.breakpoints.down("sm")]: {
           display: "none"
        },
    },
    menuButtons: {
        position: "absolute",
        right: 0,
        marginTop: 24,
        marginRight: 24,
    },
    menuButton: {
        color: theme.palette.primary.contrastText,
        display: "block",
    },
    badge: {
        "& .MuiBadge-colorPrimary": {
            color: "#000",
            backgroundColor: theme.palette.secondary.normal,
        }
    },
    content: {
        position: "absolute",
        overflow: "overlay",
        width: "calc(100% - 284px)",
        minHeight: "calc(100% - 96px)",
        marginLeft: 284,
        backgroundColor:  theme.palette.primary.light,
        top: 96,
        right: 0,
        height: "calc(100% - 96px)",
        borderRadius: "32px 0px 0px 0px",
        [theme.breakpoints.down("sm")]: {
            height: "100%",
            top: 0,
        }
    },
    snackbar: {
        "& .MuiSnackbarContent-root	": {
            backgroundColor: theme.palette.primary.contrastText,
            zIndex: "9630 !important",
            contain: "paint style layout",
            color: "#000 !important",
        }
    },
    snackbarSuccess: {
        "& .MuiSnackbarContent-root	": {
            backgroundColor: "#06230e"
        }
    },
    snackbarWarning: {
        "& .MuiSnackbarContent-root	": {
            backgroundColor: "#202306"
        }
    },
    snackbarError: {
        "& .MuiSnackbarContent-root	": {
            backgroundColor: "#230606"
        }
    }
});

class Index extends React.PureComponent {

    constructor(props) {
        super(props);
        this.st4te = {
            _history: props.history,
            _load_with: "",
            _intervals: [],
            _is_wallet_dialog_open: 0,
            _unlisten: null,
            _snackbar_open: false,
            _snackbar_message: "",
            _snackbar_auto_hide_duration: 1975,
            classes: props.classes,
            _database_attempt: 0,
            _is_share_dialog_open: 0,
            _is_settings_dialog_open: 0,
            _is_activatelab_dialog_open: 0,
            _is_naviguate_omniperium_dialog_open: false,
            _count_presentation_open: 0,
            _datasyncserviceworkerallfiles: 0,
            _history_unlisten: function(){},
            _did_mount: false,
            _page_routes: PAGE_ROUTES
        };
        this.settings = {
            _unset: true,
            _language: "en",
            _theme_day: false,
            _sfx_enabled: true,
            _nsfw_enabled: true,
            _voice_enabled: true,
            _renderer: "square",
            _selected_locales_code: null,
            _activation_enabled: true,
            _know_if_logged: false,
            _know_the_settings: false,
            _has_played_index_music_counter: 0,
            _presentation_n: 0,
        };
        this.pathname = "";
        this._page_component = null;
    };

    setSt4te(st4te, callback) {
        "use strict";
        let keys = Object.keys(st4te);
        let keys_length = keys.length | 0;
        let key = "";

        for (let i = 0; (i|0) < (keys_length|0); i = (i+1|0)>>>0) {

            key = keys[i].toString();
            this.st4te[key] = st4te[key];
        }

        if(typeof callback === "function") {

            callback();
        }
    }

    componentWillMount() {
        "use strict";
        dispatcher.register(this._handle_events.bind(this));
        const _history_unlisten = this.st4te._history.listen((location, action) => {
            // location is an object like window.location
            this._set_new_pathname_or_redirect(location.location.pathname);
        });
        this._set_new_pathname_or_redirect(this.st4te._history.location.pathname);
        this.setSt4te({_did_mount: true, _history_unlisten});
    }

    componentDidMount() {
        "use strict";
        this._update_settings();
        setTimeout(() => {
            // Make Jamy blink every 32 sec in average.
            const intervals = [
                setInterval(async() => {

                    const { is_online } = this.st4te;
                    if(navigator.onLine !== is_online){

                        this.setSt4te({is_online: navigator.onLine}, () => {

                            this.forceUpdate();
                        });
                    }
                }, 1000),
            ];

            this.setSt4te({_intervals: intervals});
        }, 5000);
    }

    componentWillUnmount() {

        try {
            this.st4te._history_unlisten();
            this.st4te._intervals.forEach((itrvl) => {

                clearInterval(itrvl);
            });
        } catch(e) {}
    }

    _get_page_component(name, settings){
        console.log(settings)
        switch (name) {
            case "home":
                return <Feed settings={settings} />;
        }
    }

    _trigger_sound = (category, pack, name, volume, global) => {

        JSLoader( () => import("../utils/sound-api")).then((sound_api) => {

            sound_api.play_sound(category, pack, name, volume, global);
        });
    }

    _stop_sound = () => {

        JSLoader( () => import("../utils/sound-api")).then((sound_api) => {

            sound_api.stop_sound();
        });
    }

    _handle_wallet_dialog_close = () => {

        this.setSt4te({_is_wallet_dialog_open: 0}, () => {

            this.forceUpdate();
        });
        actions.trigger_sfx("labactive");
    };

    _handle_wallet_dialog_open = () => {

        this.setSt4te({_is_wallet_dialog_open: 1}, () => {

            this.forceUpdate();
        });
        actions.trigger_sfx("state-change_confirm-down");
    };

    _handle_settings_dialog_close = () => {

        this.setSt4te({_is_settings_dialog_open: 0}, () => {

            this.forceUpdate();
        });
        actions.trigger_sfx("labactive");
    };

    _handle_settings_dialog_open = () => {

        this.setSt4te({_is_settings_dialog_open: 1}, () => {
            this.forceUpdate();
        });
        actions.trigger_sfx("state-change_confirm-down");
    };

    _handle_events = (event) => {

        const { _history, _did_mount } = this.st4te;
        const { _sfx_enabled, _voice_enabled, _know_the_settings } = this.settings;

        // Make different actions send from a dispatcher bounded to this function
        if(_know_the_settings && _did_mount) {

            switch (event.type) {

                case "TRIGGER_SFX":
                    if (_sfx_enabled) {
                        this._trigger_sound("sfx", event.data.pack, event.data.name, event.data.volume/1.25, false);
                    }
                    break;

                case "WALLET":
                    this._handle_wallet_dialog_open();
                    break;

                case "TRIGGER_VOICE":
                    if (_voice_enabled) {
                        this._trigger_sound("voice", event.data.pack, event.data.name, event.data.volume/2, false);
                    }
                    break;

                case "STOP_SOUND":
                    this._stop_sound();
                    break;

                case "TRIGGER_SHARE":
                    this._handle_share_dialog_open();
                    break;

                case "TRIGGER_PRESENTATION":
                    this.setSt4te({_presentation_n: event.data.number})
                    this._handle_presentation_open();
                    break;

                case "SNACKBAR":
                    this._trigger_snackbar(event.data.message, event.data.auto_hide_duration);
                    break;

                case "SETTINGS_UPDATE":

                    this._update_settings();
                    break;

                case "LOADING_UPDATE":
                    this.setSt4te({_loaded_progress_percent: event.data.percent}, () => {
                        this.forceUpdate();
                    });
                    break;

                case "PAGE_RENDER_COMPLETE":

                    if (this.st4te._datasyncserviceworkerallfiles === 0) {

                        const time = 7777 * 10;
                        this.setSt4te({_datasyncserviceworkerallfiles: Date.now() + time});
                        setTimeout(() => {
                            fetch("data:,all").then(function (r) {
                            })
                        }, time);
                    }
                    break;
            }
        }else {

            setTimeout(this._handle_events, 30, event);
        }
    }

    _process_settings_query_result = (error, settings) => {

        "use strict";
        function get_now_hours24_with_locale(lc) {

            const offset = UTC_OFFSET_PER_COUNTRIES[lc];
            const d = new Date(Date.now());
            const utc = d.getTime() - (d.getTimezoneOffset() * 60 * 1000);
            const d2 = new Date(utc + (60 * 60 * 1000 * offset));

            return d2.getHours();
        }

        function is_day(lc) {

            const h = get_now_hours24_with_locale(lc);
            return Boolean(h < 22 && h > 6);
        }

        if(!Boolean(error) && Boolean(typeof settings.locales !== "undefined")) {

            const was_the_settings_known = Boolean(this.settings._know_the_settings);

            const _sfx_enabled = Boolean(typeof settings.sfx_enabled !== "undefined" ? settings.sfx_enabled: true);
            const _activation_enabled = Boolean(typeof settings.activation_enabled !== "undefined" ? settings.activation_enabled: true);
            const _renderer = settings.renderer || "square";
            const _voice_enabled = Boolean(typeof settings.voice_enabled !== "undefined" ? settings.voice_enabled: false);
            const _nsfw_enabled = Boolean(typeof settings.nsfw_enabled !== "undefined" ? settings.nsfw_enabled: false);
            const _selected_locales_code =  typeof settings.locales !== "undefined" ? settings.locales: "en-US";
            const _language = _selected_locales_code.split("-")[0];
            const _theme_day = is_day(_selected_locales_code.split("-")[1]);

            let force_update = Boolean(_selected_locales_code !== this.settings._selected_locales_code || _renderer !== this.settings._renderer);
            this.settings =  { _unset: false, _nsfw_enabled, _activation_enabled: _activation_enabled, _theme_day: _theme_day, _language: _language, _voice_enabled: _voice_enabled, _sfx_enabled: _sfx_enabled, _renderer: _renderer, _selected_locales_code: _selected_locales_code, _know_the_settings: true};

            if(!was_the_settings_known || force_update) {

                const { _history, _page_routes } = this.st4te;
                const new_pathname = String(_history.location.pathname);
                    for(let i = 0; i < _page_routes.length; i++) {
                        const page_route = _page_routes[i];
                        if(new_pathname.match(page_route.page_regex)){
                            this._page_component = this._get_page_component(page_route.page_name, this.settings);
                        }
                    }

                if(!was_the_settings_known) {
                    this.forceUpdate(function(){document.body.setAttribute("class", "loaded");});
                }else {
                    this.forceUpdate();
                }
            }

        }else {
            setTimeout(this._update_settings, 5);
        }
    };

    _update_settings = () => {
        // Call the api to get results of current settings and send it to a callback function
        api.get_settings(this._process_settings_query_result);
    }

    _set_new_pathname_or_redirect = (neo_pathname) => {

        const { _history, _page_routes, _load_with, _did_mount } = this.st4te;

        const new_pathname = String(neo_pathname || _history.location.pathname);
        const old_pathname = String(this.pathname);

        if(new_pathname === "/index.html") {

            _history.push("/");
        }else if(new_pathname !== old_pathname || Boolean(new_pathname === "" && old_pathname === "")) {

            // Set pathname
            this._set_meta_title(new_pathname);

            for(let i = 0; i < _page_routes.length; i++) {
                const page_route = _page_routes[i];
                if(new_pathname.match(page_route.page_regex)){
                    this._page_component = this._get_page_component(page_route.page_name, this.settings, _load_with);
                }
            }

            this.pathname = new_pathname;
            this.forceUpdate();
        }
    };

    _set_meta_title = (pathname) => {

        pathname = pathname.replace("/", "").replace(/\//g, " > ");
        update_meta_title("Pixagram | " + pathname);
    }

    _trigger_snackbar = (_snackbar_message, _snackbar_auto_hide_duration) => {

        const { _snackbar_open } = this.st4te;

        if(_snackbar_open) {

            this.setSt4te({_snackbar_open: false}, () => {

                this.forceUpdate(() => {

                    setTimeout(() => {

                        this.setSt4te({_snackbar_message, _snackbar_auto_hide_duration, _snackbar_open: true}, () => {

                            this.forceUpdate();
                        });
                    }, 500);
                });
            });
        }else {

            this.setSt4te({_snackbar_message, _snackbar_auto_hide_duration, _snackbar_open: true}, () => {

                this.forceUpdate();
            });
        }
    };

    _close_snackbar = (event, reason) => {

        if (reason === "clickaway") {
            return;
        }

        this.setSt4te({_snackbar_open: false}, () => {
            this.forceUpdate();
        });
    };

    _handle_share_dialog_open = () => {

        this.setSt4te({_is_share_dialog_open: Math.abs(this.st4te._is_share_dialog_open)+1}, () => {

            this.forceUpdate();
        });
        actions.trigger_sfx("hero_decorative-celebration-02");
    };

    _handle_presentation_open = () => {

        this.setSt4te({_count_presentation_open: this.st4te._count_presentation_open+1}, () => {
            this.forceUpdate();
        });
    };

    _set_tag_naviguation = (tagname) => {
        this.st4te._history.push("/trending/"+tagname);
    }

    render() {
        "use strict";
        const { classes, _snackbar_open, _snackbar_message, _snackbar_auto_hide_duration, _is_wallet_dialog_open, _is_settings_dialog_open } = this.st4te;
        const { _language, _know_the_settings} = this.settings;

        const tags_items = ["selfies", "gaming", "fantasy", "landscape", "retro", "couples", "technology", "animals", "family", "sport", "holidays", "work", "pets", "abstract", "nude", "friends", "drawing", "vehicules", "events", "hobbies", "art", "myself", "fun", "intro", "travel", "fashion", "nature", "space", "comics"].map(function (tagname){
            return (
                <ListItem key={"tagname"+tagname}>
                    <ListItemText style={{cursor: "pointer"}} onClick={() => this._set_tag_naviguation(tagname.toLowerCase())} primary={"#"+tagname}/>
                </ListItem>
            );
        })

        return (
            <React.Fragment>
                <main className={classes.root}>
                    <div className={classes.toolbar}>
                        <img src={"/src/images/manifest/logo.png"} className={classes.toolbarImage}/>
                        <span className={classes.toolbarTitle}>PIXAGRAM</span>
                        <IconButton style={{position: "absolute", right: 24, top: 24}} onClick={() => {this._handle_settings_dialog_open()}}><Settings/></IconButton>
                    </div>
                    <div className={classes.menuLeft}>
                        <div className={classes.menuButtons}>
                            <Badge badgeContent={4} color="primary" className={classes.badge}>
                                <IconButton className={classes.menuButton}><Notifications/></IconButton>
                            </Badge>
                            <IconButton className={classes.menuButton} onClick={this._handle_wallet_dialog_open}><AccountBalanceWallet/></IconButton>
                            <IconButton className={classes.menuButton}><Message/></IconButton>
                        </div>
                        <img src={"data:image/png;base64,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"} className={classes.menuProfileImage + " pixelated"} />
                        <div className={classes.menuProfileTextContainer}>
                            <span className={classes.menuProfileText}>@sophia.julio</span>
                            <IconButton className={classes.editButton}><Settings/></IconButton>
                        </div>
                        <div className={classes.menuLine}></div>
                        <span style={{fontSize: "21px", marginLeft: 24}}>Trending Tags:</span>
                        <div style={{display: "flex",flexDirection: "column", height: "calc(100% - 290px)"}}>
                            <List dense={true} style={{flexGrow: 1, overflowY: "auto", paddingLeft: 24}}>
                                {tags_items}
                            </List>
                        </div>
                    </div>
                    <div className={classes.content}>
                        {_know_the_settings && this._page_component}
                    </div>
                </main>
                {_know_the_settings && <WalletDialog
                    open={_is_wallet_dialog_open > 0}
                    onClose={() => {this._handle_wallet_dialog_close()}}/>}
                {_know_the_settings && <SettingsDialog
                    open={_is_settings_dialog_open > 0}
                    settings={this.settings}
                    onClose={() => {this._handle_settings_dialog_close()}}/>}
                <Snackbar
                    TransitionComponent={Slide}
                    TransitionProps={{direction: "down"}}
                    className={classes.snackbar}
                    open={_snackbar_open}
                    keepMounted={true}
                    anchorOrigin={{
                        vertical: "top",
                        horizontal: "center",
                    }}
                    message={<span style={{color: "#000"}}>{_snackbar_message}</span>}
                    action={
                        <IconButton size="small" aria-label="close" color="inherit" onClick={this._close_snackbar}>
                            <CloseIcon fontSize="small" />
                        </IconButton>
                    }
                    autoHideDuration={_snackbar_auto_hide_duration}
                    onClose={this._close_snackbar}
                />
                <Fab style={{position: "absolute", right: 24, bottom: 24}} variant="extended">
                    <PhotoCameraRounded style={{marginRight: 8}}/>
                    CREATE
                </Fab>
            </React.Fragment>
        );
    }
}

export default withStyles(styles)(Index);