// V7: a draw leaf has a known number of new cards, although their identities
// remain unknown. Restore only this missing hand-count term from skillBonus.
const boundary = require('./905-draw-boundary.js');

const PUBLIC_DRAW_CREDIT = 28;
function searchTurnDrawResource(initial, opts = {}) {
  return boundary.searchTurnDrawBoundary(initial, { ...opts, publicDrawCredit: PUBLIC_DRAW_CREDIT });
}

module.exports = { ...boundary, searchTurnDrawBoundary: searchTurnDrawResource,
  searchTurnDrawResource, PUBLIC_DRAW_CREDIT };
