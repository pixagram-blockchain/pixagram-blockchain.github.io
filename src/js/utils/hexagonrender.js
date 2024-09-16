/* MIT License, Copyright (c) 2023 Affolter Matias*/
const AFunction = Object.getPrototypeOf(  function(){}).constructor;

var hexagonrender = function hexagonrender(image_data, scale) {

    function initializeCanvas(width, height) {
        "use strict";
        width = width || 1;
        height = height || 1;
        let canvas, context;

        canvas = new OffscreenCanvas(width, height);
        context = canvas.getContext('2d');

        return { canvas, context };
    }

    function initConstants(radius) {
        var fr = Math.fround;
        const CONSTANTS = new Float32Array(6), CONSTANTS_X = new Float32Array(6), CONSTANTS_Y = new Float32Array(6);
        CONSTANTS[0] = fr(Math.ceil(radius / 12) / 2 + 1.75); // LINE_WIDTH
        CONSTANTS[1] = fr(2 * Math.PI / 6); // A
        CONSTANTS[2] = fr(radius); // Radius
        CONSTANTS[3] = fr(radius * 2); // Diameter
        CONSTANTS[4] = fr(Math.sin(CONSTANTS[1])); // SIN(A)
        CONSTANTS[5] = fr(Math.cos(CONSTANTS[1])); // COS(A)

        // 6X Hexagon coordinate
        for (let i = 0; i < 6; i++) {
            CONSTANTS_X[i] = fr(CONSTANTS[2] * Math.cos(CONSTANTS[1] * i));
            CONSTANTS_Y[i] = fr(CONSTANTS[2] * Math.sin(CONSTANTS[1] * i));
        }

        return {
            CONSTANTS,
            CONSTANTS_X,
            CONSTANTS_Y
        };
    }

    function createCanvasWithFallback(width, height) {
        // Attempt to create an OffscreenCanvas
        return initializeCanvas(width, height).context;
    }

    function generateFinalImageData(originalImageData, radius) {
        "use strict";
        if (radius <= 1 || radius >= 100) {
            throw new Error("Invalid radius value. Must within 1 and 100");
        }

        const {CONSTANTS, CONSTANTS_X, CONSTANTS_Y} = initConstants(radius);

        // Create an intermediate canvas to draw hexagon onto it
        let canvas, ctx;
        ctx = createCanvasWithFallback(
            originalImageData.width * CONSTANTS[3] - (Math.floor(originalImageData.width / 2) * CONSTANTS[2]), // Hexagons are taking 1x Diameter less 1/2 radius of width
            originalImageData.height * CONSTANTS[3] - (Math.floor(originalImageData.height / 2) * CONSTANTS[2]) // Hexagons are taking a height that is computed differently
        );
        canvas = ctx.canvas;

        const ratio = Math.fround(canvas.height / (originalImageData.height * (CONSTANTS[3] * CONSTANTS[4]) + (originalImageData.width % 2 === 0 ? CONSTANTS[3] : CONSTANTS[2])));

        let uint32HexMap = {};
        let dataview = new DataView(new ArrayBuffer(4));
        function uint32ToHex(uint32) {
            "use strict";
            uint32 = (uint32 | 0) >>> 0;

            if (uint32 in uint32HexMap) {
                return uint32HexMap[uint32];
            }else {
                dataview.setUint32(0, uint32, false);
                uint32HexMap[uint32] = "#".concat("00000000".concat(dataview.getUint32(0, true).toString(16)).slice(-8));
                return uint32HexMap[uint32];
            }
        }

        function getColor(data32a, w, x, y) {
            "use strict";
            return uint32ToHex(data32a[(y * w + x | 0) >>> 0]);
        }

        function drawHexagon(ctx, vari, color) {
            "use strict";
            // Define the style of painting on our canvas context
            ctx.lineWidth = CONSTANTS[0]|0;
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.beginPath();
            // Draw all intersections in a new path
            ctx.lineTo(vari[1] + CONSTANTS_X[0]|0, (vari[2] + CONSTANTS_Y[0])*ratio|0);
            ctx.lineTo(vari[1] + CONSTANTS_X[1]|0, (vari[2] + CONSTANTS_Y[1])*ratio|0);
            ctx.lineTo(vari[1] + CONSTANTS_X[2]|0, (vari[2] + CONSTANTS_Y[2])*ratio|0);
            ctx.lineTo(vari[1] + CONSTANTS_X[3]|0, (vari[2] + CONSTANTS_Y[3])*ratio|0);
            ctx.lineTo(vari[1] + CONSTANTS_X[4]|0, (vari[2] + CONSTANTS_Y[4])*ratio|0);
            ctx.lineTo(vari[1] + CONSTANTS_X[5]|0, (vari[2] + CONSTANTS_Y[5])*ratio|0);
            // Close the path and fill the area
            ctx.closePath(); ctx.stroke(); ctx.fill();
        }

        // Cache for storing pre-rendered tiles
        let colorTileCache = {};
        let zeros = new Float32Array(3).fill(CONSTANTS[2]);
        function getColorTile(ctx, color) {
            "use strict";
            if (!colorTileCache[color]) {
                let tileCtx = createCanvasWithFallback(CONSTANTS[3], CONSTANTS[3]);
                drawHexagon(tileCtx, zeros, color)
                colorTileCache[color] = tileCtx.canvas;
            }
            return colorTileCache[color];
        }

        function drawHexagonCached(ctx, vari, color) {
            "use strict";
            let colorTile = getColorTile(ctx, color);
            ctx.drawImage(colorTile, vari[1]-CONSTANTS_X[0], (vari[2]-CONSTANTS_X[0]) * ratio);
        }

        function drawGrid(ctx, data32a, width, height, sizeX, sizeY) {
            "use strict";
            let posX = 0, posY = 0;
            let vari = new Float32Array(3);
            vari[0] = sizeX % 2 === 1 ? CONSTANTS[2] : CONSTANTS[3];

            for (vari[2] = CONSTANTS[2]; posY < sizeY; vari[2] += vari[0] * CONSTANTS[4]) {
                posX = 0;
                vari[1] = CONSTANTS[2];
                for (
                    var j = 0;
                    posX < sizeX;
                    vari[1] = Math.fround(vari[1] + CONSTANTS[2] * (1 + CONSTANTS[5])),
                        vari[2] = Math.fround(vari[2] + (-1) ** j++ * CONSTANTS[2] * CONSTANTS[4])
                ) {
                    drawHexagonCached(ctx, vari, getColor(data32a, sizeX, posX, posY));
                    posX++;
                }
                posY++;
            }
        }

        const dataUint32 = new Uint32Array(originalImageData.data.buffer);
        //ctx.globalCompositeOperation = "source-over";
        drawGrid(ctx, dataUint32, canvas.width, canvas.height, originalImageData.width, originalImageData.height);
        return ctx.getImageData(0, 0, canvas.width, canvas.height)
    }

    return generateFinalImageData(image_data, scale);
};


var functionString = `
  ${hexagonrender.toString()}
    self.onmessage = function onmessage(event) {
        if (event.data.type === 'imageData') {
            var result = hexagonrender(event.data.imageData, event.data.data.scale);
            self.postMessage(result);
        }
    };
`;

var functionSize = function(width, height, r){
    var diameter = Math.fround(r * 2);
    var radius = Math.fround(r);
    var finalWidth = width * diameter - (Math.floor(width / 2) * radius); // Hexagons are taking 1x Diameter less 1/2 radius of width
    var finalHeight = height * diameter - (Math.floor(height / 2) * radius); // Hexagons are taking a height that is computed differently
    return {
        width: finalWidth,
        height: finalHeight,
        arrayBufferLength: finalWidth * finalHeight * 4
    }
}

module.exports = {functionString: functionString, functionSize: functionSize};
