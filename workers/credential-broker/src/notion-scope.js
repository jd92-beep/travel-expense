// Notion's integration may see more than the personal database registered to
// this account. Page/block identifiers are not authority. Accept only the
// operations the ledger actually uses and follow direct parents at write time.
// These guards do not apply to the separate approved legacy broker identity.
function sameId(a, b) {
  const norm = id => id.replace(/-/g, '').toLowerCase();
  return typeof a === 'string' && typeof b === 'string' && !!norm(a) && norm(a) === norm(b);
}

function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function only(value, keys) {
  return object(value) && Object.keys(value).every(k => keys.includes(k));
}

function supportedChildren(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(block =>
    object(block) && ['image', 'code'].includes(block.type)
    && only(block, ['object', 'type', block.type]) && object(block[block.type]));
}

export async function routePersonalNotion({ path, method, body, registered, call, forbidden }) {
  function requireScope(ok) {
    if (!ok) throw forbidden();
  }
  const identity = /^[A-Za-z0-9_-]{1,100}$/;
  requireScope(identity.test(registered));
  const readPage = async id => {
    requireScope(typeof id === 'string' && identity.test(id));
    const page = await call('/pages/' + id, 'GET');
    requireScope(page?.object === 'page' && sameId(page.id, id) && sameId(page.parent?.database_id, registered));
    return page;
  };
  const query = path.indexOf('?');
  const route = query < 0 ? path : path.slice(0, query);
  const db = /^\/databases\/([A-Za-z0-9_-]+)(\/query)?$/.exec(route);
  const page = /^\/pages\/([A-Za-z0-9_-]+)$/.exec(route);
  const block = /^\/blocks\/([A-Za-z0-9_-]+)(\/children)?$/.exec(route);
  if (query >= 0) {
    requireScope(method === 'GET' && block?.[2]);
    const params = new URLSearchParams(path.slice(query + 1));
    for (const key of params.keys()) requireScope(['start_cursor', 'page_size'].includes(key) && params.getAll(key).length === 1);
  }
  if (db) {
    requireScope(sameId(db[1], registered));
    if (db[2]) requireScope(method === 'POST' && only(body, ['filter', 'sorts', 'page_size', 'start_cursor']));
    else requireScope((method === 'GET' && body == null)
      || (method === 'PATCH' && only(body, ['properties']) && object(body.properties)));
  } else if (route === '/pages') {
    requireScope(method === 'POST' && only(body, ['parent', 'properties', 'children'])
      && object(body.properties) && only(body.parent, ['type', 'database_id'])
      && (!body.parent.type || body.parent.type === 'database_id')
      && sameId(body.parent.database_id, registered)
      && (!('children' in body) || supportedChildren(body.children)));
  } else if (page) {
    if (method === 'GET' && body == null) return readPage(page[1]);
    requireScope(method === 'PATCH' && ((only(body, ['properties']) && object(body.properties))
      || (only(body, ['archived']) && body.archived === true)));
    const current = await readPage(page[1]);
    requireScope(!current.archived && !current.in_trash);
  } else if (block && block[2]) {
    requireScope((method === 'GET' && body == null)
      || (method === 'PATCH' && only(body, ['children']) && supportedChildren(body.children)));
    // The clients read and append page children, not arbitrary nested blocks.
    const parent = await readPage(block[1]);
    requireScope(!parent.archived && !parent.in_trash);
  } else if (block) {
    requireScope(method === 'PATCH' && only(body, ['code']) && object(body.code));
    const current = await call(route, 'GET');
    requireScope(current?.object === 'block' && sameId(current.id, block[1])
      && current.type === 'code' && !current.archived && !current.in_trash);
    const parent = await readPage(current.parent?.page_id);
    requireScope(!parent.archived && !parent.in_trash);
  } else {
    throw forbidden();
  }
  return call(path, method, body);
}
