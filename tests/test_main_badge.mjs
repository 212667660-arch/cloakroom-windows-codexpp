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
let slot;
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
    registerSlot(value) { slot = value; },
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
};
connect(document.head, true);

vm.runInNewContext(fs.readFileSync("extension/cloakroom-windows-bridge/main.js", "utf8"), {
  window, document, CustomEvent: TestCustomEvent,
});

const host = new TestNode("slot");
connect(host, true);
const releaseSlot = slot.render({ container: host });
await new Promise((resolve) => setTimeout(resolve, 0));

const badge = host.children[0];
assert.equal(badge.children[1].textContent, "最低严格");
assert.equal(host.replaceCount, 1, "status refresh replaced the composer badge");

window.dispatchEvent(new TestCustomEvent("cloakroom-privacy-state", { detail: { label: "更严格" } }));
assert.equal(host.children[0], badge, "privacy state event replaced the composer badge");
assert.equal(host.replaceCount, 1, "privacy state event changed the composer layout");
assert.equal(badge.children[1].textContent, "更严格");

releaseSlot();
const replacementHost = new TestNode("replacement-slot");
connect(replacementHost, true);
const releaseReplacement = slot.render({ container: replacementHost });
const replacementBadge = replacementHost.children[0];
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(replacementHost.children[0], replacementBadge);
assert.equal(replacementHost.replaceCount, 1);
releaseReplacement();

for (const cleanup of cleanups) cleanup();
console.log("PASS composer badge remains stable across status refresh and privacy state updates");
