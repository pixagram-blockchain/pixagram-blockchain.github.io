import React from "react";
import withStyles from "@material-ui/core/styles/withStyles";
import MenuItem from "@material-ui/core/MenuItem";
import MenuList from "@material-ui/core/MenuList";
import ListItemIcon from "@material-ui/core/ListItemIcon";
import ListItemText from "@material-ui/core/ListItemText";
import Menu from "@material-ui/core/Menu";
import FavoriteIcon from "@material-ui/icons/Favorite";
import ShareIcon from "@material-ui/icons/Share";
import Description from "@material-ui/icons/Description";
import HowToVote from "@material-ui/icons/HowToVote";

const styles = theme => ({

});


class PaperCardMenuOption extends React.PureComponent {

    constructor(props) {
        super(props);
        this.state = {
            classes: props.classes,
            data: props.data,
            xy: props.xy || [],
        };
    };

    componentWillReceiveProps(new_props) {
        this.setState(new_props, () => {
            this.forceUpdate();
        });
    }

    render() {

        const {
            xy,
            classes
        } = this.state;

        const _menu_mouse_x = xy[0] | 0;
        const _menu_mouse_y = xy[1] | 0;

        return (
            <Menu
                className={classes.menu}
                PaperProps={{
                    style: {
                        backgroundColor: "#111",
                        overflowY: "overlay",
                        contain: "paint style layout",
                        scrollBehavior: "smooth",
                        userSelect: "none",
                        pointerEvents: !Boolean(_menu_mouse_y) && !Boolean(_menu_mouse_x) ? "none": "all"
                    },
                }}
                onContextMenu={function (e){e.preventDefault();}}
                MenuListProps={{dense: true}}
                transitionDuration={{enter: 125, exit: 250}}
                open={Boolean(_menu_mouse_y) || Boolean(_menu_mouse_x)}
                onClose={this.props.onClose}
                disablePortal={false}
                keepMounted={true}
                anchorReference="anchorPosition"
                anchorPosition={{ top: _menu_mouse_y|0, left: _menu_mouse_x|0 }}
            >
                <MenuList>
                    <MenuItem>
                        <ListItemIcon>
                            <FavoriteIcon fontSize={"small"}/>
                        </ListItemIcon>
                        <ListItemText primary={"Favorite"}/>
                    </MenuItem>
                    <MenuItem>
                        <ListItemIcon>
                            <ShareIcon fontSize={"small"}/>
                        </ListItemIcon>
                        <ListItemText primary={"Share"}/>
                    </MenuItem>
                    <MenuItem>
                        <ListItemIcon>
                            <HowToVote fontSize={"small"}/>
                        </ListItemIcon>
                        <ListItemText primary={"Votes"}/>
                    </MenuItem>
                    <MenuItem>
                        <ListItemIcon>
                            <Description fontSize={"small"}/>
                        </ListItemIcon>
                        <ListItemText primary={"Details"}/>
                    </MenuItem>
                </MenuList>
            </Menu>
        );
    }
}

export default withStyles(styles)(PaperCardMenuOption);
