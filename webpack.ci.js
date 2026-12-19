// The production build for a machine nobody sits in front of (GitHub Actions).
//
// It is webpack.config.js, unchanged, minus webpack-bundle-analyzer. That
// plugin starts a report server on port 8888 when the build is done and keeps
// the process alive until someone stops it: fine at a desk, but a CI job
// would wait on it until it times out.
//
//   npm run build -- --config webpack.ci.js
//
// Everything else (entry, output, chunking, minifier) is read from the one
// config, so a change there reaches both builds.
const config = require("./webpack.config.js");

config.plugins = (config.plugins || []).filter(
    (plugin) => !(plugin && plugin.constructor && plugin.constructor.name === "BundleAnalyzerPlugin"));

module.exports = config;
