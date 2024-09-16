import React from "react";
import withStyles from "@material-ui/core/styles/withStyles";
import Card from "@material-ui/core/Card";
import CardHeader from "@material-ui/core/CardHeader";
import Avatar from "@material-ui/core/Avatar";
import IconButton from "@material-ui/core/IconButton";
import CardActions from "@material-ui/core/CardActions";
import Tooltip from "@material-ui/core/Tooltip";
import MoreVertIcon from "@material-ui/icons/MoreVert";
import ArrowUp from "@material-ui/icons/ArrowDropUp";
import ArrowDown from "@material-ui/icons/ArrowDropDown";
import {xbrz, hex} from "../utils/render-pool";
import TimeAgo from "javascript-time-ago";
import en from 'javascript-time-ago/locale/en'
TimeAgo.addDefaultLocale(en)
const timeAgo = new TimeAgo('en-US')

const styles = theme => ({
    card: {
        width: "100%",
        borderRadius: "16px",
        marginTop: "24px",
        backgroundColor: theme.palette.secondary.normal,
        "&.MuiCard-root": {
            contain: "layout paint style",
            overflow: "inherit",
            userSelect: "none"
        }
    },
    authorName: {
        color: "#eee",
        cursor: "pointer",
    },
    image: {
        width: "100%",
        cursor: "pointer",
        userSelect: "none",
        contain: "style layout"
    },
    payout: {
        marginLeft: "auto",
        marginRight: 12,
        color: theme.palette.primary.actionLighter,
    }
});


class PaperCard extends React.PureComponent {

    constructor(props) {
        super(props);
        this.st4te = {
            classes: props.classes,
            data: props.data,
            timeAgo: timeAgo,
            renderer: props.renderer,
            nsfw: props.nsfw,
            size: props.size,
            wont_move: props.wont_move,
            image_height: props.image_height || 0,
            image_width: props.image_width || 0,
            column_width: props.column_width,
            key: props.key,
            rowIndex: props.rowIndex,
            columnIndex: props.columnIndex,
            style: props.style || {},
            _canvas: null,
            _image: null,
            _imagePreload: null,
            width: 0,
            height: 0
        };
    };

    componentWillReceiveProps(new_props) {

        if(new_props.renderer !== this.st4te.renderer || new_props.wont_move !== this.st4te.wont_move || new_props.nsfw !== this.st4te.nsfw || this.st4te.style !== new_props.style){

            if(this.st4te.data.image !== new_props.data.image) {
                this.setSt4te({_imagePreload: new_props.size.image, ...new_props}, () => {
                    this.forceUpdate();
                });
            }else {
                this.setSt4te({...new_props}, () => {
                    this.forceUpdate();
                });
            }
        }
    }

    setSt4te = (state, callback) => {
        this.st4te = Object.assign(this.st4te, state);
        callback();
    }

    setCanvasRef = (can) => {

        if(typeof can === "undefined") {return this._set_size();}
        if(can == null) {return this._set_size();}
        if(typeof can.width === "undefined") {return this._set_size();}
        if(can.width == null) {return this._set_size();}
        if(typeof can.getContext !== "function"){ return; }

        var _canvas = can;
            _canvas.context = can.getContext("2d");
        this.setSt4te({_canvas}, () => {
            this._set_size();
        })
    };

    _render_hex = () => {
        this._render_square();
        const scale = Math.max(Math.min(99, 600 / this.st4te.size.width), 3);
        hex(this.st4te.size.image_data, scale,(imgd) => {
            this.st4te._canvas.width = imgd.width;
            this.st4te._canvas.height = imgd.height;
            this.st4te._canvas.style.aspectRatio = `${imgd.width} / ${imgd.height}`;
            this.st4te._canvas.context.putImageData(imgd, 0, 0)
        });
    }
    _render_smooth = () => {
        this._render_square();
        const scale = Math.max(Math.min(6, (600 / this.st4te.size.width)|0), 2);
        xbrz( this.st4te.size.image_data, scale,(imgd) => {
            this.st4te._canvas.width = imgd.width;
            this.st4te._canvas.height = imgd.height;
            this.st4te._canvas.style.aspectRatio = `${imgd.width} / ${imgd.height}`;
            this.st4te._canvas.context.putImageData(imgd, 0, 0)
        });
    }
    _render_lcd = () => {
        this._render_square();
    }
    _render_square = () => {
        this.st4te._canvas.width = this.st4te.size.ctx.canvas.width;
        this.st4te._canvas.height = this.st4te.size.ctx.canvas.height;
        this.st4te._canvas.style.aspectRatio = `${this.st4te.size.ctx.canvas.width} / ${this.st4te.size.ctx.canvas.height}`;
        this.st4te._canvas.context.drawImage(this.st4te.size.ctx.canvas, 0, 0)
    }

    _set_size = () => {

        if(this.st4te.renderer === "hexagon") {
            this._render_hex();
        }else if(this.st4te.renderer === "xbrz") {
            this._render_smooth();
        }else if(this.st4te.renderer === "lcd") {
            this._render_lcd();
        }else {
            this._render_square();
        }
    }

    render() {

        const {
            data,
            classes,
            width,
            height,
            nsfw,
            renderer,
            style,
            key,
            image_height,
            image_width,
            wont_move
        } = this.st4te;

        const upvotesText = data.upVotesNumber + " Up-vote" + ((data.upVotesNumber > 1) ? "s": "");
        const downvotesText = data.downVotesNumber + " Down-vote" + ((data.downVotesNumber > 1) ? "s": "");
        const payout = parseFloat(data.payout.replace("$", ""));
        const payoutVotes = parseFloat(payout * 1/3).toFixed(2);
        const payoutContent = parseFloat(payout * 2/3).toFixed(2);

        return (
            <Card key={key} className={classes.card} style={{...style, ...(!wont_move ? {pointerEvents: "none", touchActions: "none"}: {})}}>
                <CardHeader
                    avatar={<Avatar src={data.author.image}/>}
                    action={
                        <IconButton onClick={(event) => {this.props.onMenuClick(event, data)}}>
                            <MoreVertIcon />
                        </IconButton>
                    }
                    title={data.title}
                    subheader={<span>{timeAgo.format(data.date) + " by "}<span className={classes.authorName} onClick={(event) => { this.props.onAuthorClick(event, data)}}>{data.author.name}</span></span>}
                />
                <canvas
                    ref={this.setCanvasRef}
                    className={classes.image + " pixelated"}
                    width={width || image_width}
                    height={height || image_height}
                    onClick={this.props.onOpen}
                    style={{filter: ((data.nsfw && !nsfw) ? "blur(24px)": "none"), aspectRatio: `${width || image_width} / ${height || image_height}`}}
                    key={width+":"+height+"-"+((data.nsfw && !nsfw) ? "nsfw": "sfw")+"-"+renderer}
                />
                <CardActions disableSpacing>
                    <Tooltip arrow title={upvotesText}>
                        <IconButton aria-label="Up-Vote">
                            <ArrowUp />
                        </IconButton>
                    </Tooltip>
                    <Tooltip arrow title={downvotesText}>
                        <IconButton aria-label="Down-Vote">
                            <ArrowDown />
                        </IconButton>
                    </Tooltip>
                    <Tooltip arrow title={"Curators: $"+payoutVotes+".\n+\nAuthor: $"+payoutContent}>
                        <span className={classes.payout}>{data.payout}</span>
                    </Tooltip>
                </CardActions>
            </Card>
        );
    }
}

export default withStyles(styles)(PaperCard);
