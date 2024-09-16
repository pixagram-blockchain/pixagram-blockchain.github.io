import XXHashWASM from "xxhash-wasm";
var xxh = {};
XXHashWASM().then(function(hasher){
    xxh = hasher;
});
import {Colors} from "simdope";

var img_rel_list = new Set();
var img_objs_array = {};

let stuff = () => {

    const get_id = (base64) => {

        return xxh.create64(BigInt(0xA4DE7666)).update(base64).digest();
    };

    const has = (id) => {

        return img_rel_list.has(id)
    };

    const add = (r) => {

        img_rel_list.add(r.id);
        img_objs_array[r.id] = r;
    };

    const get_new_img_obj = (base64, callback) => {

        const id = get_id(base64);
        if(has(id)) {

            callback(img_objs_array[id]);
        } else {

            format_png_base64(base64, id,(r) => {

                add(r);
                callback(r);
            });
        }
    };

    const format_png_base64 = (base64, id, callback_function) => {

        let img_obj = {id:id};
        let img = new Image();
        img.onload = () => {

            let canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;

            let ctx = canvas.getContext('2d');

            ctx.drawImage(img, 0, 0);

            img_obj.ctx = ctx;
            img_obj.width = img.naturalWidth;
            img_obj.height = img.naturalHeight;
            img_obj.image_data = ctx.getImageData(0, 0, img_obj.width, img_obj.height);

            img_obj.colors =  new Colors(img_obj.image_data.data.buffer).get_deduplicated_sorted_uint32a();

            callback_function(img_obj);

        };
        img.decoding = "async";
        img.src = base64;
    };

    return {has, get_new_img_obj, get_id};
}

module.exports = stuff;