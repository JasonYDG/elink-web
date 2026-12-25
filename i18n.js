"use strict";

const ELinkI18n = (() => {
    const preference = "elink-console-language";
    let language = "en";
    try {
        const saved = localStorage.getItem(preference);
        if (saved === "zh-CN" || saved === "en") language = saved;
        // First visit follows any Chinese tag in the browser's language list; older or unknown locales fall back to English.
        else if (typeof navigator !== "undefined" && (navigator.languages?.length ? navigator.languages : [navigator.language]).some(tag => tag?.toLowerCase().startsWith("zh"))) language = "zh-CN";
    } catch (_) { /* The console also works with session-only preferences. */ }

    function format(key, args) {
        const message = language === "en" && Object.hasOwn(englishMessages, key) ? englishMessages[key] : key;
        return args.length ? message.replace(/\{(\d+)\}/g, (_, n) => String(args[n])) : message;
    }

    // Device diagnostics in old backups and receipts are stored in Chinese.
    // Match complete system messages only. User names and reminder bodies bypass this path.
    const patterns = Object.keys(englishMessages)
        .filter(key => key.includes("{0}") && !/\}\{/.test(key))
        .sort((a, b) => b.length - a.length)
        .map(key => {
            const literals = key.split(/\{\d+\}/g).map(s => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&"));
            return {key, pattern: new RegExp("^" + literals.join("(.*?)") + "$", "u")};
        });
    function diagnostic(value, depth = 0) {
        if (language !== "en" || typeof value !== "string" || !/\p{Script=Han}/u.test(value)) return value;
        if (Object.hasOwn(englishMessages, value)) return englishMessages[value];
        if (value.length > 768) return value;
        for (const {key, pattern} of patterns) {
            const match = pattern.exec(value);
            if (match) return format(key, match.slice(1).map(part => depth < 4 ? diagnostic(part, depth + 1) : part));
        }
        if(depth<4&&value.includes(" · "))return value.split(" · ").map(part=>diagnostic(part,depth+1)).join(" · ");
        return value;
    }

    function select(value) {
        language = value === "zh-CN" ? value : "en";
        try { localStorage.setItem(preference, language); } catch (_) {}
    }

    // Capture only the shipped HTML before the application adds any user content.
    function bindPage() {
        const bindings = [];
        const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode, source = node.data, key = source.trim();
            if (Object.hasOwn(englishMessages, key)) {
                bindings.push(() => { if (node.isConnected) node.data = source.replace(key, () => format(key, [])); });
            }
        }
        for (const element of document.querySelectorAll("[aria-label],[alt],[placeholder],[title]")) {
            for (const name of ["aria-label", "alt", "placeholder", "title"]) {
                const key = element.getAttribute(name);
                if (Object.hasOwn(englishMessages, key)) bindings.push(() => element.setAttribute(name, format(key, [])));
            }
        }
        const name = document.getElementById("template-name"), defaultName = name.defaultValue;
        return () => {
            document.documentElement.lang = language;
            document.getElementById("console-language").value = language;
            for (const render of bindings) render();
            if (name.value === name.defaultValue) name.value = format(defaultName, []);
            name.defaultValue = format(defaultName, []);
        };
    }

    return {get language() { return language; }, select, format, diagnostic, bindPage};
})();

function ui(key, ...args) { return ELinkI18n.format(key, args); }

