// V8: In Quest 905, skill 122 only draws up to five cards. With five cards or
// an empty deck it consumes MP/use without changing the hand or combo state.
const resource = require('./905-draw-resource.js');

function searchTurnProductiveRestoration(initial, opts = {}) {
  return resource.searchTurnDrawResource(initial, { ...opts, rejectEmptyRestoration: true });
}

module.exports = { ...resource, searchTurnDrawBoundary: searchTurnProductiveRestoration,
  searchTurnProductiveRestoration };
