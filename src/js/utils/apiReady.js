"use strict";

// The api object is built once and initialized in place: wait for it the way
// the pages' loaders do (a short poll), for ten seconds at most. Resolves to
// whether it is.
const apiReady = (api) => new Promise((resolve) => {
    let tries = 0;
    const check = () => {
        if (api && api.initialized) { resolve(true); return; }
        if (++tries > 40) { resolve(false); return; }
        setTimeout(check, 250);
    };
    check();
});

export default apiReady;
