"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const protocol = require("../protocol.js");

const root = path.join(__dirname, "..");
const source = ["messages-en.js", "i18n.js"].map(file => fs.readFileSync(path.join(root, file), "utf8")).join("\n");

test("fresh browsers default to English and explicit choices survive reopening", () => {
    const saved = new Map();
    function open() {
        const context = vm.createContext({localStorage: {
            getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value)
        }});
        return vm.runInContext(source + "\n({locale: ELinkI18n, ui})", context);
    }
    const first = open();
    assert.equal(first.locale.language, "en");
    assert.equal(first.ui("选择 {0}", "我的屏幕 {1}"), "Choose 我的屏幕 {1}");
    assert.equal(first.locale.diagnostic("蓝牙写入 42（136 字节）"), "Bluetooth write 42 (136 bytes)");
    first.locale.select("zh-CN");
    const second = open();
    assert.equal(second.locale.language, "zh-CN");
    assert.equal(second.ui("选择 {0}", "ELINK"), "选择 ELINK");
    second.locale.select("en");
    assert.equal(open().locale.language, "en");
});

test("first visits follow a Chinese browser language and still fall back to English", () => {
    function open(extra) {
        const context = vm.createContext(Object.assign({localStorage: {
            getItem: () => null, setItem: () => {}
        }}, extra));
        return vm.runInContext(source + "\n({locale: ELinkI18n})", context);
    }
    assert.equal(open({navigator: {language: "zh-CN"}}).locale.language, "zh-CN");
    assert.equal(open({navigator: {language: "zh"}}).locale.language, "zh-CN");
    assert.equal(open({navigator: {language: "en-US"}}).locale.language, "en");
    assert.equal(open({navigator: {languages: ["en-US", "zh-CN"], language: "en-US"}}).locale.language, "zh-CN");
    assert.equal(open({navigator: {languages: ["en-US"], language: "en-US"}}).locale.language, "en");
    assert.equal(open({navigator: {languages: [], language: "zh-CN"}}).locale.language, "zh-CN");
    assert.equal(open({}).locale.language, "en");
});

test("English poetry cards annotate the original artwork in both native layouts", () => {
    const config = JSON.parse(fs.readFileSync(path.join(root, "config.json")));
    const styles = JSON.parse(fs.readFileSync(path.join(root, "tools/gallery-layouts.json")));
    const poems = new Set(styles.items.filter(item => item.main).map(item => item.slug));
    for (const item of config.gallery) {
        const en = item.english;
        assert.match(en.title, /^[\x20-\x7e]+$/);
        if (!poems.has(item.pair)) continue;
        assert.match(en.caption, /^[\x20-\x7e]+$/);
        assert.ok(en.caption.split(" ").length>=12);
        assert.ok(!Object.hasOwn(en,"frame")&&!Object.hasOwn(en,"path"));
        assert.ok(config.legacy_gallery.some(old=>old.path===en.previous_path));
        const png = fs.readFileSync(path.join(root, item.path));
        assert.equal(png.readUInt32BE(16), item.width);
        assert.equal(png.readUInt32BE(20), 122);
        const frame = fs.readFileSync(path.join(root, item.frame));
        assert.equal(frame.length, 8000);
        assert.equal(require("node:crypto").createHash("sha256").update(frame).digest("hex"), item.sha256);
        assert.equal(protocol.crc32(frame), item.crc32);
        if (item.layout === "calendar") assert.deepEqual(protocol.photoFrame(frame, 0), Uint8Array.from(frame));
    }
});
