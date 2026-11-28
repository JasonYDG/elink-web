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
    // Route mocked device I/O through the same firmware selector as the console.
    if (globals.ELinkRenderer) {
        globals.ELinkFontRenderer ??= globals.ELinkRenderer;
        globals.ELinkLargeTextRenderer ??= globals.ELinkRenderer;
        globals.ELinkInsetStatusRenderer ??= globals.ELinkRenderer;
    }
    const fonts = fs.readFileSync(path.join(__dirname, "..", "render-1.5.45.js"), "utf8");
    vm.runInContext(fonts.slice(fonts.indexOf("function usesNewPanelFonts(")), context);
    vm.runInContext("ELinkI18n.select(" + JSON.stringify(language) + ")", context);
    return context;
};
