import xbrz from "./xBRZ";
import hex from "./hexagonrender";

class WorkerManager {
    constructor() {
        this.workers = new Map(); // Holds both dedicated and shared workers
    }

    // Method to create a dedicated worker from a string
    createWorker(workerName, workerScript, isShared = false) {
        if (this.workers.has(workerName)) {
            return this.workers.get(workerName).worker;
        }

        const blob = new Blob([workerScript], { type: 'application/javascript' });
        const workerURL = URL.createObjectURL(blob);
        let worker;

        if (isShared) {
            worker = new SharedWorker(workerURL);
        } else {
            worker = new Worker(workerURL);
        }

        this.workers.set(workerName, { worker, type: isShared ? 'shared' : 'dedicated' });
        return worker;
    }

    // Register a worker (dedicated or shared) from a string
    registerWorker(workerName, workerScript, isShared = false) {
        return this.createWorker(workerName, workerScript, isShared);
    }

    // Send data to the worker and handle receiving data
    sendDataToWorker(workerName, data, options = {}) {
        const workerObj = this.workers.get(workerName);

        if (!workerObj) {
            throw new Error(`Worker ${workerName} not found`);
        }

        const { worker, type } = workerObj;

        const message = { type: options.type || 'default', data };
        const transferables = [];

        if (options.type === 'canvas') {
            const offscreen = options.canvas.transferControlToOffscreen();
            message.canvas = offscreen;
            transferables.push(offscreen);
        } else if (options.type === 'sharedBuffer') {
            message.sharedArrayBuffer = options.sharedArrayBuffer;
            transferables.push(options.sharedArrayBuffer);
        } else if (options.type === 'imageData') {
            message.imageData = data.data;
        }

        if (type === 'dedicated') {
            worker.postMessage(message, transferables);
        } else if (type === 'shared') {
            worker.port.postMessage(message, transferables);
            worker.port.start();
        }

        if (type === 'dedicated') {
            worker.onmessage = (event) => {
                if (options.onReceive) {
                    options.onReceive(event.data);
                }
            };
        } else if (type === 'shared') {
            worker.port.onmessage = (event) => {
                if (options.onReceive) {
                    options.port.onReceive(event.data);
                }
            };
        }
    }

    // Terminate a worker
    terminateWorker(workerName) {
        const workerObj = this.workers.get(workerName);
        if (workerObj) {
            if (workerObj.type === 'dedicated') {
                workerObj.worker.terminate();
            } else if (workerObj.type === 'shared') {
                workerObj.worker.port.close();
            }
        }
    }

    deleteWorker(workerName) {
        const workerObj = this.workers.get(workerName);
        if (workerObj) {
            if (workerObj.type === 'dedicated') {
                workerObj.worker.delete();
            } else if (workerObj.type === 'shared') {
                workerObj.worker.port.delete();
            }
        }
    }
}

const manager = new WorkerManager();

// Register workers only once
manager.registerWorker('hex', hex.functionString, false);
manager.registerWorker('xbrz', xbrz.functionString, false);

var queueXBRZ = false;

const WHAT = ["hex", "xbrz"];
function terminate(what_not) {
    for(var i = 0; i < WHAT.length; i++) {
        var what = WHAT[i];
        if(what !== what_not){
            manager.terminateWorker(what);
        }
    }
}

function xbrzF(image_data, scale, callback) {
    manager.sendDataToWorker('xbrz', {
        data: image_data,
        scale: scale,
    }, {
        type: 'imageData',
        onReceive: function (r) {
            callback(r);
            queueXBRZ = false;
        }
    });
}

function xbrzFA(image_data, scale, callback){
    //terminate("xbrz");
    if(queueXBRZ) {
        setTimeout(function (){
            xbrzFA(image_data, scale, callback);
        }, 10)
    }else {
        queueXBRZ = true;
        xbrzF(image_data, scale, callback);
    }
}

var queueHEX = false;
function hexF(image_data, scale, callback) {
    return new Promise(function (res, rej) {
        manager.sendDataToWorker('hex', {
            data: image_data,
            scale: scale
        }, {
            type: 'imageData',
            onReceive: function (r){
                callback(r);
                queueHEX = false;
            }
        });
    });
}

function hexFA(image_data, scale, callback){
    //terminate("hex");
    if(queueHEX) {
        setTimeout(function (){
            hexFA(image_data, scale, callback);
        }, 10)
    }else {
        queueHEX = true;
        hexF(image_data, scale, callback);
    }
}


module.exports = {
    xbrz: xbrzFA,
    hex: hexFA
}
