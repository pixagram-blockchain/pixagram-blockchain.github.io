import React from "react";
import { HISTORY } from "../utils/constants";
import withStyles from "@material-ui/core/styles/withStyles";
import actions from "../actions/utils";
import JSLoader from "../utils/JSLoader";
import { Masonry, CellMeasurer, CellMeasurerCache, createMasonryCellPositioner } from "react-virtualized";
import ImageMeasurer from "../components/ImageMeasurer";

import PaperCard from "../components/PaperCard";
import {Tab, Tabs, Paper} from "@material-ui/core";
import PaperCardMenuOption from "../components/PaperCardMenuOption";

class MasonryExtended extends Masonry {
    _getEstimatedTotalHeight() {
        const {cellCount, cellMeasurerCache, width} = this.props;

        const estimatedColumnCount = Math.floor(
            width / (cellMeasurerCache || {}).defaultWidth || 0,
        );

        const estimateTotalHeight = this._positionCache.estimateTotalHeight(
            cellCount,
            estimatedColumnCount,
            (cellMeasurerCache || {}).defaultHeight || 0,
        );

        return isFinite(estimateTotalHeight) ? estimateTotalHeight : 0;
    }
}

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
    },
    masonry: {
        overflow: "overlay",
        "& > .ReactVirtualized__Masonry": {
            position: "absolute",
            margin: 0,
            scrollBehavior: "smooth",
            overscrollBehavior: "none",
            touchAction: "pan-y",
            willChange: "scroll-position, transform !important",
            overflow: "overlay",
            padding: "72px 12px 32px 16px",
            contain: "style layout size paint",
            "& > .ReactVirtualized__Masonry__innerScrollContainer": {
                top: "auto !important",
                left: "auto !important",
                contain: "layout size style paint",
            }
        }
    },
});


class Feed extends React.PureComponent {

    constructor(props) {
        super(props);
        this.st4te = {
            classes: props.classes,
            _settings: props.settings,
            _history: HISTORY,
            _image_name_infographics: "",
            _infographics_fadein_time: 300,
            _infographics_in: true,
            _bii3_opacity: 1,
            _join_now_button_update: 0,
            _less_than_960w: true,
            _less_than_690h: true,
            sorting: 0,
            menuCardXY: [],
            menuCardData: {},
            authors: [],
            _scrolling_reset_time_interval: 300,
            _min_col_width: 10,
            _max_col_width: 1000,
            _root_width: 0,
            _root_height: 0,
            _root: null,
            _window_width: 0,
            _window_height: 0,
            _average_img_ratio: 1,
            _gutter_size: 16,
            column_count: 4,
            _column_width: 356,
            _load_more_threshold: 2000,
            _overscan_by_pixels: 6000,
            _cell_positioner: null,
            _cell_positioner_config: null,
            _masonry: null,
            _cell_measurer_cache: null,
            _scroll_top: 0,
            _top_scroll_of_el_by_index: [],
            _height_of_el_by_index: [],
            _x_y_of_el_by_index: [],
            data: []
        };
    };

    componentWillMount() {

        window.addEventListener("resize", this._updated_dimensions);
        actions.trigger_page_render_complete();
        actions.trigger_loading_update(0);
        setTimeout(() => {

            actions.trigger_loading_update(100);
        }, 300);

        JSLoader( () => import("../data/posts")).then(({POSTS}) => {

            this.st4te.data = POSTS;
            this.forceUpdate(() =>  {
                this._updated_dimensions();
            })
        });
    }

    setSt4te(st4te, callback) {
        "use strict";
        st4te = st4te || {};
        this.st4te = Object.assign(this.st4te, st4te);
        if(typeof callback == "function"){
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

        this.setSt4te({_posts: [], _window_width, _window_height, _load_more_threshold: _window_height * 2}, () => {

            this.forceUpdate(() => {

                const { _root, _gutter_size, _window_width, _window_height, data } = this.st4te;
                let { _column_count } = this.st4te;

                if(_root) {

                    const root_rect = _root.getBoundingClientRect();
                    const _root_width = root_rect.width;
                    const _root_height = root_rect.height;

                    if(_window_width < 100 || _root_width < 100 || _root_height < 100 || _window_height < 100) {

                        setTimeout(() => {

                            this._updated_dimensions()
                        }, 50);

                    }else {

                        if(_window_width > 1920) {

                            _column_count = 6;
                        }else if(_window_width > 1280) {

                            _column_count = 4;
                        }else if(_window_width > 960) {

                            _column_count = 3;
                        }else if(_window_width > 480) {

                            _column_count = 2;
                        }else {

                            _column_count = 1;
                        }

                        // View width
                        const _column_width = Math.floor(
                            (root_rect.width - (_column_count+1) * _gutter_size) / _column_count
                        );

                        this.setSt4te({_overscan_by_pixels: (2 - (1-(1/_column_count))) * 6000, _posts: [...data], _column_width, _column_count, _root_width, _root_height}, () => {

                            this._init_cell_measurements();
                        });
                    }

                }else {

                    setTimeout(() => {

                        this._updated_dimensions();
                    }, 50);
                }
            });
        });

        if(update){
            this.setSt4te({_less_than_960w, _less_than_690h, _window_width, _window_height}, () => {
                this.forceUpdate();
            })
        }
    }

    componentWillReceiveProps(new_props){

        const rendering_engine_changed = new_props.settings._renderer !== this.st4te._settings._renderer;
        this.setSt4te({_settings: new_props.settings}, () => {
            if(rendering_engine_changed){

                this.forceUpdate()
            }
        });
    }

    componentWillUnmount() {
        try {
            window.removeEventListener("resize", this._updated_dimensions);
        } catch(e) {}
    };

    _recompute_cell_measurements = (callback_function = () => {}) => {

        const {_cell_measurer_cache, _masonry, _cell_positioner, _column_count, _gutter_size, _column_width } = this.st4te;

        if(_cell_measurer_cache != null && _masonry != null && _cell_positioner != null) {

            let _cell_positioner_config = {
                cellMeasurerCache: _cell_measurer_cache,
                columnCount: _column_count,
                columnWidth: _column_width,
                spacer: _gutter_size,
            };

            _cell_measurer_cache.clearAll();
            _cell_positioner.reset(_cell_positioner_config);
            _masonry.clearCellPositions();
            _masonry.forceUpdate();

            this.setSt4te({_cell_positioner, _cell_positioner_config, _cell_measurer_cache}, () => {
                this.forceUpdate(() => {
                    callback_function();
                })
            });

        }else {

            this._init_cell_measurements(callback_function);
        }
    };

    _set_masonry_ref = (element) => {

        if(element === null) { return}
        this.setSt4te({_masonry: element}, () => {
            this._init_cell_measurements();
        });
    };

    _set_root_ref = (element) => {

        if(element === null) { return}
        this.setSt4te({_root: element});
    };

    _cell_renderer = (data) => {

        const {index, key, parent, style, isScrolling} = data;
        const { _root_height, _masonry, _column_width, _cell_measurer_cache, _column_count, _settings } = this.st4te;

        if(typeof _masonry.props.itemsWithSizes[index] === "undefined") {return}
        const {item, size} =  _masonry.props.itemsWithSizes[index];
        const scroll_top = _masonry._scrollingContainer.scrollTop;

        if(!Boolean(size.id) || !size.height){return}
        const columnIndex = index % _column_count;
        const rowIndex = (index - columnIndex) / _column_count;
        const image_height = Math.ceil(_column_width * (size.height / size.width)) || 0;

        style.width = 0 + _column_width;
        let {_top_scroll_of_el_by_index, _height_of_el_by_index, _x_y_of_el_by_index} = this.st4te;

        const top = 0 + style.top;
        const height = 0 + style.height;
        const bottom = top + height;

        _top_scroll_of_el_by_index[index] = top;
        _height_of_el_by_index[index] = height;
        _x_y_of_el_by_index[index] = [rowIndex, columnIndex];

        const soon_visible_threshold = _root_height / 2;
        const soon_or_visible = soon_visible_threshold + bottom > scroll_top && top < scroll_top + _root_height + soon_visible_threshold;

        this.setSt4te({_top_scroll_of_el_by_index, _height_of_el_by_index});

        return (
            <CellMeasurer cache={_cell_measurer_cache} index={index} key={key} parent={parent}>
                <PaperCard
                    nsfw={_settings._nsfw_enabled}
                    data={item}
                    renderer={_settings._renderer}
                    onMenuClick={this.openCardMenu}
                    wont_move={!isScrolling && soon_or_visible}
                    size={size}
                    column_width={_column_width}
                    image_height={image_height}
                    image_width={_column_width}
                    id={size.id}
                    rowIndex={rowIndex}
                    columnIndex={columnIndex}
                    style={style}
                />
            </CellMeasurer>
        );
    };

    _init_cell_measurements = (callback_function = () => {}) => {

        this.forceUpdate(() => {

            if(this.st4te._cell_measurer_cache != null && this.st4te._cell_positioner_config != null && this.st4te._cell_positioner != null) {

                this._recompute_cell_measurements(callback_function);
            }else {

                const {_column_count, _column_width, _gutter_size} = this.st4te;

                let _cell_measurer_cache = new CellMeasurerCache({
                    defaultHeight: 600,
                    defaultWidth: _column_width,
                    fixedWidth: true,
                });

                let _cell_positioner_config = {
                    cellMeasurerCache: _cell_measurer_cache,
                    columnCount: _column_count,
                    columnWidth: _column_width,
                    spacer: _gutter_size,
                };

                let _cell_positioner = createMasonryCellPositioner(_cell_positioner_config);

                this.setSt4te({ _cell_measurer_cache, _cell_positioner, _cell_positioner_config}, () => {

                    this.forceUpdate(() => {

                        const update_masonry = (callback_function = () => {}) => {

                            const { _masonry } = this.st4te;
                            if(!_masonry){
                                
                                setTimeout(() => {
                                    update_masonry(callback_function);
                                }, 50);
                            }else {

                                this.forceUpdate(() => {
                                    _masonry.forceUpdate(() => {
                                        callback_function();
                                    });
                                });
                            }
                        };

                        update_masonry(callback_function);
                    });
                });
            }
        });
    }

    scroll_to = (scroll) => {

        const { _masonry } = this.st4te;

        if(_masonry) {

            if(typeof scroll === "undefined") {

                _masonry._scrollingContainer.scrollTop = this.st4te._scroll_top;
                _masonry.forceUpdate();
            }else {

                this.setSt4te({_scroll_top: scroll}, () => {

                    _masonry._scrollingContainer.scrollTop = scroll;
                    _masonry.forceUpdate();
                });
            }
        }

    };

    _handle_masonry_scroll = (scroll_data) => {

        const { _load_more_threshold, _loading_posts } = this.st4te;
        const { scrollTop, scrollHeight, clientHeight } = scroll_data;

        if(!_loading_posts) {

            if(scrollTop + clientHeight + _load_more_threshold > scrollHeight && scrollHeight > clientHeight) {

                //this._load_more();
            }
        }

        //this.setSt4te({_scroll_top: scrollTop});
    };


    handle_sorting_change = (event, sorting) => {
        this.setSt4te({sorting}, () => {
            this.forceUpdate();
        })
    }

    openCardMenu = (event, data) => {
        this.setSt4te({menuCardXY: Int32Array.of(event.x - 24, event.y - 24), menuCardData: data}, () => {
            this.forceUpdate();
        });
    };
    closeCardMenu = () => {
        this.setSt4te({menuCardXY: Int32Array.of(0, 0), menuCardData: {}}, () => {
            this.forceUpdate();
        });
    };

    render() {

        const { classes } = this.st4te;
        let { _less_than_960w, _less_than_690h, data, sorting, menuCardXY, menuCardData, _settings } = this.st4te;
        const {  _window_width, _window_height, _cell_positioner, _cell_measurer_cache, _overscan_by_pixels, _scroll_top, _posts} = this.st4te;

        const width = _window_width;
        const height = _window_height;
        const page_width = (width > 960) ? width-284: width;
        const post_list_window_margin_top = (width > 960) ?
            96:
            64;
        const post_list_height = height - post_list_window_margin_top


        return (
            <div ref={this._set_root_ref}>
                <Tabs
                    style={{margin: 16, width: "calc(100% - 32px)", borderRadius: "16px", position: "absolute", top: 0, left: 0, zIndex: 1}}
                    className={classes.mainTab}
                    value={sorting}
                    variant="fullWidth"
                    indicatorColor="primary"
                    textColor="primary"
                    onChange={this.handle_sorting_change}
                    fullwidth={true}
                >
                    <Tab label="Created" />
                    <Tab label="Hot" />
                    <Tab label="Trending" />
                    <Tab label="Promoted" />
                </Tabs>
                <ImageMeasurer
                    className={classes.masonry}
                    items={_posts}
                    image={item => item.image}
                    keyMapper={item => item.id}
                >
                    {
                        (itemsWithSizes) => {
                            return (
                                <MasonryExtended
                                scrollTop={_scroll_top}
                                scrollingResetTimeInterval={666}
                                onScroll={this._handle_masonry_scroll}
                                height={post_list_height}
                                cellCount={itemsWithSizes.length}
                                itemsWithSizes={itemsWithSizes}
                                keyMapper={index => (itemsWithSizes[index] || {size:{id: Math.random()}}).size.id}
                                cellMeasurerCache={_cell_measurer_cache}
                                cellPositioner={_cell_positioner}
                                cellRenderer={this._cell_renderer}
                                overscanByPixels={_overscan_by_pixels}
                                ref={this._set_masonry_ref}
                                width={page_width}
                                />
                            )
                        }
                    }
                </ImageMeasurer>
                <PaperCardMenuOption xy={menuCardXY} data={menuCardData} onClose={this.closeCardMenu}/>
            </div>
        );
    }
}

export default withStyles(styles)(Feed);
