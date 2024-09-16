import React from "react";

import { t } from "../utils/t";
import withStyles from "@material-ui/core/styles/withStyles";
import Dialog from "@material-ui/core/Dialog";
import DialogContent from "@material-ui/core/DialogContent";
import Typography from "@material-ui/core/Typography";
import Divider from "@material-ui/core/Divider";
import FormControlLabel from "@material-ui/core/FormControlLabel";
import Switch from "@material-ui/core/Switch";
import TextField from "@material-ui/core/TextField";
import Radio from "@material-ui/core/Radio";
import RadioGroup from "@material-ui/core/RadioGroup";
import Autocomplete from "@material-ui/lab/Autocomplete";

import { LANGUAGES, CURRENCY_COUNTRIES } from "../utils/constants";
import LOCALES from "../utils/constant_locales";
import get_svg_in_b64 from "../utils/svgToBase64";

import api from "../utils/api";
import actions from "../actions/utils";
import fuzzy from "fuzzy";

const styles = theme => ({
    subTitle: {
        margin: "24px 0px 12px 0px"
    },
    dialogContent: {
        margin: "12px 0px 24px 0px"
    }
});

class SettingsDialog extends React.Component {

    constructor(props) {
        super(props);
        this.state = {
            classes: props.classes,
            open: props.open,
            _locales: LOCALES,
            _currency_countries: CURRENCY_COUNTRIES,
            _language: document.documentElement.lang,
            ...props.settings
        };
    };

    componentWillMount() {

        actions.trigger_loading_update(0);
        actions.trigger_page_render_complete();
        setTimeout(() => {

            actions.trigger_loading_update(100);
        }, 300);
    }

    componentWillReceiveProps(nextProps, nextContext) {

        var settings = nextProps.settings;
        if(this.state.open !== nextProps.open || this.state._renderer !== settings._renderer) {
            this.setState({open: nextProps.open, ...settings}, () => {
                this.forceUpdate();
            });
        }
    }

    _on_settings_changed = () => {

        actions.trigger_voice("rewriting_deep_layer_protocols");
        actions.trigger_loading_update(0);
        setTimeout(() => {

            actions.trigger_loading_update(100);
        }, 250);

        actions.trigger_settings_update();
        actions.trigger_snackbar("Settings updated!");
    }

    _handle_locales_changed = (event, value) => {

        if(value) {

            const settings = { locales: value.original.code };
            this.setState({_selected_locales_code: value.original.code || "en-US", _language: value.original.code.split("-")[0] || "en-US"});
            api.set_settings(settings, this._on_settings_changed);
            actions.trigger_sfx("ui_lock");
        }
    }

    _handle_sfx_enabled_switch_change = (event) => {

        const checked = Boolean(this.state._sfx_enabled);

        if(checked){

            actions.trigger_sfx("ui_lock");
        }else {

            actions.trigger_sfx("ui_unlock");
        }

        const settings = { sfx_enabled: !checked };
        this.setState({_sfx_enabled: !checked});
        api.set_settings(settings,  this._on_settings_changed);
    };

    _handle_voice_enabled_switch_change = (event) => {

        const checked = Boolean(this.state._voice_enabled);

        if(checked){

            actions.trigger_sfx("ui_lock");
            actions.stop_sound();
        }else {

            actions.trigger_sfx("ui_unlock");
        }

        const settings = { voice_enabled: !checked };
        this.setState({_voice_enabled: !checked});
        api.set_settings(settings,  this._on_settings_changed);
    };

    _handle_nsfw_enabled_switch_change = (event) => {

        const checked = Boolean(this.state._nsfw_enabled);

        if(checked){

            actions.trigger_sfx("ui_lock");
            actions.stop_sound();
        }else {

            actions.trigger_sfx("ui_unlock");
        }

        const settings = { nsfw_enabled: !checked };
        this.setState({_nsfw_enabled: !checked});
        api.set_settings(settings,  this._on_settings_changed);
    };

    _handle_renderer_switch_change = (event) => {
        actions.trigger_sfx("ui_lock");
        console.log(event.target.defaultValue)
        const settings = { renderer: event.target.defaultValue };
        this.setState({_renderer: event.target.defaultValue});
        api.set_settings(settings,  this._on_settings_changed);
    };

    _fuzzy_filter_locales = (list, input_value) => {

        const options = {
            pre: "<b style=\"color: #000244;\">"
            , post: "</b>"
            , extract: function(element) { return element.name; }
        };

        return fuzzy.filter(input_value.inputValue, list, options);
    };

    render() {

        const {
            classes,
            open,
            keepMounted
        } = this.state;
        const { _voice_enabled, _locales,  _sfx_enabled, _nsfw_enabled, _renderer, _currency_countries, _selected_locales_code } = this.state;

        let locales = _locales[0];

        for (let i = 0; i < _locales.length; i++) {
            if(_locales[i].code == _selected_locales_code) {
                locales = _locales[i];
            }
        }

        let currencies = [];
        Object.entries(_currency_countries).forEach(entry => {
            const [key, value] = entry;
            currencies.push(key);
        });


        return (
            <Dialog open={open}
                    fullWidth={true}
                    disablePortal={false}
                    onClose={this.props.onClose}
                    keepMounted={keepMounted}>
                <DialogContent className={classes.dialogContent}>
                    <Typography component={"h1"} variant={"h4"}>Settings</Typography>
                    <Divider />
                    <Typography component={"h2"} variant={"h6"} className={classes.subTitle}>Rendering Engine</Typography>
                    <RadioGroup row name="rendering engine selection" value={_renderer} onChange={this._handle_renderer_switch_change}>
                        <FormControlLabel
                            value="square"
                            control={<Radio color="primary" />}
                            label="Square"
                            labelPlacement="bottom"
                        />
                        <FormControlLabel
                            value="hexagon"
                            control={<Radio color="primary" />}
                            label="Hexagon"
                            labelPlacement="bottom"
                        />
                        <FormControlLabel
                            value="lcd"
                            control={<Radio color="primary" />}
                            label="LCD"
                            labelPlacement="bottom"
                        />
                        <FormControlLabel
                            value="xbrz"
                            control={<Radio color="primary" />}
                            label="Painting"
                            labelPlacement="bottom"
                        />
                    </RadioGroup>
                    <Typography component={"h2"} variant={"h6"} className={classes.subTitle}>Languages</Typography>
                    <Autocomplete
                        fullWidth
                        value={locales}
                        filterOptions={this._fuzzy_filter_locales}
                        onChange={this._handle_locales_changed}
                        id="locales-autocomplete"
                        options={_locales}
                        getOptionLabel={(option) => option.name || option.original.name}
                        renderOption={(option) =>
                            <div>
                                <img src={get_svg_in_b64(option.original.svg, !LANGUAGES.includes(option.original.code.split("-")[0]))} style={{marginRight: 8, verticalAlign: "middle", height: 24}}/>
                                <span
                                    style={{color: LANGUAGES.includes(option.original.code.split("-")[0]) ? "#ffffff": "#9d9d9d"}}
                                    dangerouslySetInnerHTML={{ __html: option.string }}>
                                            </span>
                            </div>
                        }
                        renderInput={(params) => <TextField {...params} label={t( "words.locales", {FLC: true})} margin="normal" />}
                    />
                    <Typography component={"h2"} variant={"h6"} className={classes.subTitle}>User Interface</Typography>
                    <FormControlLabel
                        value={"Enable sound effects"}
                        control={<Switch checked={_sfx_enabled} onChange={this._handle_sfx_enabled_switch_change} color="primary" />}
                        label={"Enable sound effects"}
                        labelPlacement="end"
                    />
                    <FormControlLabel
                        value={"Enable voice effects"}
                        control={<Switch checked={_voice_enabled} onChange={this._handle_voice_enabled_switch_change} color="primary" />}
                        label={ "Enable voice effects"}
                        labelPlacement="end"
                    /><br />
                    <FormControlLabel
                        value={"Enable NSFW"}
                        control={<Switch checked={_nsfw_enabled} onChange={this._handle_nsfw_enabled_switch_change} color="primary" />}
                        label={ "Enable Not Safe For Watching"}
                        labelPlacement="end"
                    />
                </DialogContent>
            </Dialog>
        );
    }
}

export default withStyles(styles)(SettingsDialog);
