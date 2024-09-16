import React from "react";
import pngdb from "../utils/png-db";
const pngdby = pngdb();

class ImageMeasurer extends React.PureComponent {

    constructor(props) {
        super(props);

        this.st4te = {
            className: props.className,
            items: props.items,
            keyMapper: props.keyMapper,
            image: props.image,
            children: props.children,
            itemsWithSizes: [],
            itemsWithSizesComputed: [],
        }
    }

    setSt4te(st4te, callback) {
        "use strict";
        st4te = st4te || {};
        this.st4te = Object.assign(this.st4te, st4te);
        callback();
    }

    componentWillReceiveProps(nextProps) {

        let {items, image} = nextProps;

        const itemChanged = true;
        const itemsWithSizes = itemChanged ? new Array(items.length): this.st4te.itemsWithSizes;

        this.setSt4te({...nextProps, itemsWithSizes, itemsWithSizesComputed: itemChanged ? []: this.st4te.itemsWithSizesComputed}, () => {

            if(itemChanged) {

                this.maybe_render();

                items.forEach((item, index) => {

                    if(!this.st4te.itemsWithSizesComputed[index]) {
                        pngdby.get_new_img_obj(image(item), (size) => {this._on_size_computed(size, index, item)});
                    }
                });
            }
        });
    }

    _on_size_computed = (size, index, item) => {

        let {itemsWithSizes, itemsWithSizesComputed} = this.st4te;

        itemsWithSizes[index] = {
            size: size,
            item: item
        };

        itemsWithSizesComputed[index] = true;
        this.setSt4te({itemsWithSizesComputed, itemsWithSizes}, () => {

            this.maybe_render();
        });
    }

    shouldComponentUpdate() {
        return false;
    }

    maybe_render = () => {

        const {items, itemsWithSizesComputed} = this.st4te;
        if(itemsWithSizesComputed.length === items.length) {
            this.forceUpdate();
        }

    }

    render() {

        const {itemsWithSizes, children, className} = this.st4te;

        return (
            <div className={className}>
                {children(itemsWithSizes)}
            </div>
        );

    }
}

export default ImageMeasurer;