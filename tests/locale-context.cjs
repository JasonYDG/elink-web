"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = ["messages-en.js", "i18n.js"]
    .map(file => fs.readFileSync(path.join(__dirname, "..", file), "utf8"))
    .join("\n");

module.exports = function localeContext(globals, language = "zh-CN") {
    const context = vm.createContext(globals);
    vm.runInContext(source, context);
    vm.runInContext("ELinkI18n.select(" + JSON.stringify(language) + ")", context);
    return context;
};
