"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const mapSource = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/map-view.js"), "utf8") + '\n' + fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/map.js"), "utf8");

test("map drawer exposes admin shelf assignment and persists item locations", () => {
  assert.match(mapSource, /id="map-assign-item"/);
  assert.match(mapSource, /id="map-assign-save"/);
  assert.match(mapSource, /DB\.mutateMap/);
});
