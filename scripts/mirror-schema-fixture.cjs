// A real database has typed properties. Keep successful mirror reads and
// writes on their intended path instead of failing on an empty test schema.
module.exports = {
  properties: {
    Store: { type: 'title' }, SourceID: { type: 'rich_text' }, TripID: { type: 'rich_text' },
    'Object Type': { type: 'select' }, Amount: { type: 'number' }, Date: { type: 'date' },
    Category: { type: 'select' }, Payment: { type: 'select' },
  },
};
