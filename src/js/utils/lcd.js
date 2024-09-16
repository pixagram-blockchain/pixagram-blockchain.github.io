
// Pixel Art Scaler: jsPixelFilter
/*
   jsPixelFilter
   Copyright (C) 2020 Kitsune Gadget
   Copyright (C) 2022 Matias Affolter
   This program is free software: you can redistribute it and/or modify
   it under the terms of the GNU General Public License as published by
   the Free Software Foundation, either version 3 of the License, or
   (at your option) any later version.

   This program is distributed in the hope that it will be useful,
   but WITHOUT ANY WARRANTY; without even the implied warranty of
   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
   GNU General Public License for more details.

   You should have received a copy of the GNU General Public License
   along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/
var fu = function(image_data, scale) {

    return new Promise(function (resolve, reject) {

        var CRT = (function () {

            "use asm";

            var sqrt = Math.sqrt;
            var cos = Math.cos;
            var sin = Math.sin;
            var min = Math.min;
            var max = Math.max;
            var imul = Math.imul;

            function apply(imageData, srcx, srcy, scale, threshold) {

                srcx = srcx | 0;
                srcy = srcy | 0;
                scale = scale | 0;
                threshold = +threshold;

                var Channels = 4;
                var SizeX = srcx * scale | 0;
                var SizeY = srcy * scale | 0;

                var ScaledImage = new Uint8ClampedArray(SizeX * SizeY * Channels);

                var total = SizeY | 0;
                var current = 0;

                var ppx = 0.0;
                var ppy = 0.0;
                var posx = 0;
                var posy = 0;
                var sub_posx = 0.0;
                var sub_posy = 0.0;
                var positionx = 0;
                var positiony = 0;
                var center = 0;
                var left = 0;
                var right = 0;
                var midleft = 0;
                var midright = 0;
                var ret = 0;
                var cr = 0;
                var cg = 0;
                var cb = 0;
                var mlb = 0;
                var mrr = 0;
                var mrg = 0;
                var lb = 0;
                var rr = 0;
                var rg = 0;
                var alpha = 0;

                for (var y = 0; y < SizeY; y = y + 1 | 0) {

                    var offset = imul(y, SizeX) | 0;
                    ppy = +(y / SizeY);

                    for (var x = 0; x < SizeX; x = x + 1 | 0) {

                        ppx = +(x / SizeX);
                        posx = ~~(ppx * srcx);
                        posy = ~~(ppy * srcy);
                        sub_posx = +(ppx * srcx * 6) % 1.0;
                        sub_posy = +(ppy * srcy * 6) % 1.0;
                        positionx = posx | 0;
                        positiony = posy | 0;

                        center = CLR(imageData, srcx, srcy, positionx, positiony, 0, 0);
                        left = CLR(imageData, srcx, srcy, positionx, positiony, -1, 0);
                        right = CLR(imageData, srcx, srcy, positionx, positiony, 1, 0);

                        if (sub_posy < 1.0 / 6.0) {

                            center = mix(center, CLR(imageData, srcx, srcy, positionx, positiony, 0, -1), 0.5 - sub_posy / 2.0);
                            left = mix(left, CLR(imageData, srcx, srcy, positionx, positiony, -1, -1), 0.5 - sub_posy / 2.0);
                            right = mix(right, CLR(imageData, srcx, srcy, positionx, positiony, 1, -1), 0.5 - sub_posy / 2.0);

                        } else if (sub_posy > 5.0 / 6.0) {

                            center = mix(center, CLR(imageData, srcx, srcy, positionx, positiony, 0, 1), sub_posy / 2.0);
                            left = mix(left, CLR(imageData, srcx, srcy, positionx, positiony, -1, 1), sub_posy / 2.0);
                            right = mix(right, CLR(imageData, srcx, srcy, positionx, positiony, 1, 1), sub_posy / 2.0);
                        }

                        var scanline_multiplier;

                        if (sub_posy < 0.5) {

                            scanline_multiplier = (sub_posy * 2) * 0.3 + 0.7;

                        } else {

                            scanline_multiplier = ((1 - sub_posy) * 2) * 0.3 + 0.7;
                        }

                        Mul(center, scanline_multiplier);
                        Mul(left, scanline_multiplier);
                        Mul(right, scanline_multiplier);

                        var odd = (ppx * srcx) & 1;

                        var gradient_position;

                        if (odd) {

                            posy = +(posy + 0.5);
                            posy = +(posy % 1.0);
                        }

                        if (posy < 1.0 / 3.0) {

                            gradient_position = +(posy * 3.0);

                            Mul(center, gradient_position * 0.6 + 0.4);
                            Mul(left, gradient_position * 0.6 + 0.4);
                            Mul(right, gradient_position * 0.6 + 0.4);

                        } else if (posy > 2.0 / 3.0) {

                            gradient_position = +(1 - posy) * 3.0;

                            Mul(center, gradient_position * 0.6 + 0.4);
                            Mul(left, gradient_position * 0.6 + 0.4);
                            Mul(right, gradient_position * 0.6 + 0.4);
                        }

                        if (posx < 1.0 / 6.0 || posx > 5.0 / 6.0) {

                            posy = +(posy + 0.5);
                            posy = +(posy % 1.0);

                            if (posy < 1.0 / 3.0) {

                                gradient_position = +(posy * 3.0);

                                if (posx < 0.5) {

                                    gradient_position = +(1 - (1 - gradient_position) * (1 - (ppx) * 6.0));

                                } else {

                                    gradient_position = +(1 - (1 - gradient_position) * (1 - (1 - ppx) * 6.0));
                                }

                                Mul(center, gradient_position * 0.6 + 0.4);
                                Mul(left, gradient_position * 0.6 + 0.4);
                                Mul(right, gradient_position * 0.6 + 0.4);

                            } else if (posy > 2.0 / 3.0) {

                                gradient_position = +(1 - posy) * 3.0;

                                if (posx < 0.5) {

                                    gradient_position = +(1 - (1 - gradient_position) * (1 - (ppx) * 6.0));

                                } else {

                                    gradient_position = +(1 - (1 - gradient_position) * (1 - (1 - ppx) * 6.0));
                                }

                                Mul(center, gradient_position * 0.6 + 0.4);
                                Mul(left, gradient_position * 0.6 + 0.4);
                                Mul(right, gradient_position * 0.6 + 0.4);
                            }
                        }

                        midleft = mix(left, center, 0.5);
                        midright = mix(right, center, 0.5);

                        cr = Red(center) | 0;
                        cg = Green(center) | 0;
                        cb = Blue(center) | 0;
                        mlb = Blue(midleft) | 0;
                        mrr = Red(midright) | 0;
                        mrg = Green(midright) | 0;
                        lb = Blue(left) | 0;
                        rr = Red(right) | 0;
                        rg = Green(right) | 0;
                        alpha = Alpha(center) | 0;

                        if (ppx < 1.0 / 6.0) {

                            ret = mix(ARGBINT(alpha, cr * 255, cg * 255, lb * 255), ARGBINT(alpha, cr * 255, cg * 255, lb * 255), sub_posx);

                        } else if (ppx < 2.0 / 6.0) {

                            ret = mix(ARGBINT(alpha, cr * 255, cg * 255, lb * 255), ARGBINT(alpha, cr * 255, cg * 255, mlb * 255), sub_posx);

                        } else if (ppx < 3.0 / 6.0) {

                            ret = mix(ARGBINT(alpha, cr * 255, cg * 255, mlb * 255), ARGBINT(alpha, mrr * 255, cg * 255, cb * 255), sub_posx);

                        } else if (ppx < 4.0 / 6.0) {

                            ret = mix(ARGBINT(alpha, mrr * 255, cg * 255, cb * 255), ARGBINT(alpha, rr * 255, cg * 255, cb * 255), sub_posx);

                        } else if (ppx < 5.0 / 6.0) {

                            ret = mix(ARGBINT(alpha, rr * 255, cg * 255, cb * 255), ARGBINT(alpha, rr * 255, mrg * 255, cb * 255), sub_posx);

                        } else {

                            ret = mix(ARGBINT(alpha, rr * 255, mrg * 255, cb * 255), ARGBINT(alpha, rr * 255, rg * 255, cb * 255), sub_posx);
                        }

                        if (positionx < 1) {

                            Mul(ret, positionx | 0);

                        } else if (positionx > srcx - 1) {

                            Mul(ret, srcx - positionx | 0);
                        }

                        if (positiony < 1) {

                            Mul(ret, positiony | 0);

                        } else if (positiony > srcy - 1) {

                            Mul(ret, srcy - positiony | 0);
                        }

                        ScaledImage[offset * Channels] = Red(ret) | 0;
                        ScaledImage[offset * Channels + 1] = Green(ret) | 0;
                        ScaledImage[offset * Channels + 2] = Blue(ret) | 0;
                        ScaledImage[offset * Channels + 3] = Alpha(ret) | 0;

                    }

                    current = current + 1 | 0;
                }

                return new ImageData(ScaledImage, SizeX, SizeY);
            }

            function mix(a, b, c) {

                a = a | 0;
                b = b | 0;
                c = +c;

                return ((a + ((b - a) * c)) | 0);
            }

            function Mul(x, y) {

                x = x | 0;
                y = +y;

                return ((x * y) | 0);
            }

            function Red(rgb) {

                rgb = rgb | 0;

                return ((rgb >>> 16) & 0xFF) | 0;
            }

            function Green(rgb) {

                rgb = rgb | 0;

                return ((rgb >>> 8) & 0xFF) | 0;
            }

            function Blue(rgb) {

                rgb = rgb | 0;

                return (rgb & 0xFF) | 0;
            }

            function Alpha(rgb) {

                rgb = rgb | 0;

                return (rgb >>> 24) | 0;
            }

            function ARGBINT(a, r, g, b) {

                a = a | 0;
                r = r | 0;
                g = g | 0;
                b = b | 0;

                return (((((a) << 24) | (r << 16) | (g << 8) | b) >>> 0) | 0);
            }

            function CLR(Input, srcx, srcy, x, y, dx, dy) {

                Input = Input | 0;
                srcx = srcx | 0;
                srcy = srcy | 0;
                x = x | 0;
                y = y | 0;
                dx = dx | 0;
                dy = dy | 0;

                var Channels = 4;

                var xx = 0;
                var yy = 0;

                xx = (x + dx) | 0;
                yy = (y + dy) | 0;

                xx = max(0, min(srcx - 1, xx)) | 0;
                yy = max(0, min(srcy - 1, yy)) | 0;

                var index = 0;

                index = ((yy * srcx + xx) * Channels) | 0;

                var r = 0;
                var g = 0;
                var b = 0;
                var a = 0;

                r = (Input[index] | 0);
                g = (Input[index + 1] | 0);
                b = (Input[index + 2] | 0);
                a = (Input[index + 3] | 0);

                return ARGBINT(a, r, g, b) | 0;
            }

            return { Apply: apply };
        }());

        resolve(new CRT.Apply(image_data.data, image_data.width, image_data.height, scale, 0));
    });
}

function crt(image_data, scale) {
    return new Promise(function(resolve, reject){
        fu(image_data, scale).then((result) => {
            resolve(result);
        });
    });
}

module.exports = { crt };