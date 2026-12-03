import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

function connect(node, value) {
  node.isConnected = value;
  for (const child of node.children) connect(child, value);
}

class TestNode {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.isConnected = false;
    this.parentElement = null;
    this.textContent = "";
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      connect(child, this.isConnected);
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    this.replaceCount = (this.replaceCount || 0) + 1;
    for (const child of this.children) {
      child.parentElement = null;
      connect(child, false);
    }
    this.children = [];
    this.append(...children);
  }

  setAttribute() {}

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
    connect(this, false);
  }
}

const listeners = new Map();
const cleanups = [];
const status = {
  executable: "cloakroom.exe",
  hooksInstalled: true,
  ready: true,
  privacy: { label: "最低严格" },
};
const window = {
  codexPlus: { extension: (register) => register({
    backend: { call: async () => status },
    registerPage() {},
    registerSlot() { throw new Error("The composer slot is deleted when Codex++ reconciles the input"); },
    registerMenuItem() {},
    setInterval() {},
    effect(effect) { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); },
    toast() {},
  }) },
  addEventListener(type, handler) {
    const handlers = listeners.get(type) || new Set();
    handlers.add(handler);
    listeners.set(type, handlers);
  },
  removeEventListener(type, handler) { listeners.get(type)?.delete(handler); },
  dispatchEvent(event) {
    for (const handler of listeners.get(event.type) || []) handler(event);
  },
};
class TestCustomEvent {
  constructor(type, options) { this.type = type; this.detail = options?.detail; }
}
const document = {
  createElement: (tag) => new TestNode(tag),
  head: new TestNode("head"),
  body: new TestNode("body"),
};
connect(document.head, true);
connect(document.body, true);
const composer = new TestNode("composer");
document.body.append(composer);

vm.runInNewContext(fs.readFileSync("extension/cloakroom-windows-bridge/main.js", "utf8"), {
  window, document, CustomEvent: TestCustomEvent,
});

await new Promise((resolve) => setTimeout(resolve, 0));

const badge = document.body.children.find((child) => child.className === "ckwb-badge");
assert.equal(badge.children[1].textContent, "最低严格");

composer.remove();
const replacement = new TestNode("replacement-composer");
document.body.append(replacement);
window.dispatchEvent(new TestCustomEvent("cloakroom-privacy-state", { detail: { label: "更严格" } }));
assert.deepEqual(document.body.children, [badge, replacement], "composer rebuild replaced the badge");
assert.equal(badge.children[1].textContent, "更严格");

for (const cleanup of cleanups) cleanup();
assert.deepEqual(document.body.children, [replacement], "extension cleanup left the badge behind");
console.log("PASS badge survives composer replacement and is removed on extension cleanup");
