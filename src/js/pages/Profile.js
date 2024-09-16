import React from "react";
import { HISTORY } from "../utils/constants";
import withStyles from "@material-ui/core/styles/withStyles";
import actions from "../actions/utils";
import JOYSON from "joyson";
import PaperCard from "../components/PaperCard";

const styles = theme => ({
    mainTab: {

        "& .MuiTab-textColorPrimary.Mui-selected": {
            color: "#fff"
        },
        "& span.MuiTabs-indicator": {
            backgroundColor: theme.palette.secondary.contrast,
        },
        "& div.MuiTabs-fixed":  {
            backgroundColor: theme.palette.secondary.light,
        }
    }
});


class Feed extends React.PureComponent {

    constructor(props) {
        super(props);
        this.st4te = {
            classes: props.classes,
            _settings: JOYSON.unpack(props.settings),
            _history: HISTORY,
            _less_than_960w: true,
            _less_than_690h: true
        };
    };

    componentWillMount() {

        window.addEventListener("resize", this._updated_dimensions);
        actions.trigger_page_render_complete();
        actions.trigger_loading_update(0);
        setTimeout(() => {

            actions.trigger_loading_update(100);
        }, 300);
    }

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


    componentDidMount() {

        this._updated_dimensions();
    }

    _updated_dimensions = () => {

        let documentElement = document.documentElement,
            body = document.body || document.getElementsByTagName('body')[0],
            _window_width = window.innerWidth || documentElement.clientWidth || body.clientWidth,
            _window_height = window.innerHeight|| documentElement.clientHeight || body.clientHeight;

        const _less_than_960w = Boolean(_window_width < 960);
        const _less_than_690h = Boolean(_window_height < 690);
        const update = this.st4te._less_than_960w !== _less_than_960w || this.st4te._less_than_690h !== _less_than_690h;

        if(update){
            this.setSt4te({_less_than_960w, _less_than_690h}, () => {
                this.forceUpdate();
            })
        }
    }

    componentWillReceiveProps(new_props){

        this.setSt4te({_settings: JOYSON.unpack(new_props.settings)}, this.forceUpdate);
    }

    componentWillUnmount() {
        try {
            window.removeEventListener("resize", this._updated_dimensions);
        } catch(e) {}
    };

    render() {

        const { classes } = this.st4te;
        let { _less_than_960w, _less_than_690h, data } = this.st4te;

        return (
            <React.Fragment>
                <PaperCard>
                    <img src={data.image}/>
                </PaperCard>
            </React.Fragment>
        );
    }
}

export default withStyles(styles)(Feed);
