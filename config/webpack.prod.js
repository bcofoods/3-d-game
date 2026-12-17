const config = require('./webpack.config');
const path = require('path');
const TerserPlugin = require('terser-webpack-plugin');
const CopyPublicPlugin = require('../plugins/copy-public-plugin');

config.mode = "production";
config.output = {
    path: path.resolve(__dirname, "../dist"),
    // 与基础配置一致使用 contenthash：内容变化才换名，便于静态资源长缓存；
    // index.html 由 HtmlWebpackPlugin 注入最新引用，需保持 no-cache。
    filename: "[name].[contenthash:8].js",
    chunkFilename: "bundle/[name].[contenthash:8].js",
    assetModuleFilename: "images/[name][ext]",
    clean: true
};
config.optimization = {
    minimizer: [new TerserPlugin({
        extractComments: false
    })]
};
config.plugins.push(new CopyPublicPlugin({
    source: "public",
    target: "dist",
    ignore: ["index.html"]
}));

module.exports = config;